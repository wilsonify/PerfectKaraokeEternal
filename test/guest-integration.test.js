/*
 * End-to-end guest tests against a real KaraokeEternal server.
 *
 * These are integration tests, not mocks: the suite starts KaraokeEternal from
 * this workspace's sibling repository, seeds its SQLite library, and drives the
 * guest page's own modules through both the direct room API and this app's
 * `/room` bridge. The two runs must agree, which is what proves the bridge does
 * not change the protocol.
 *
 * Prerequisites (checked below): KaraokeEternal installed and built with
 * `node_modules/`, `build/server/main.js` and `build/client/index.html`.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { io } from 'socket.io-client'
import { createHandler } from '../serve.js'
import { createGuestApi, createGuestSession, GUEST_STATUS } from '../js/guest/session.js'
import { searchCatalog } from '../js/guest/catalog.js'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const KES = resolve(ROOT, '..', 'KaraokeEternal')
const ADMIN = { username: 'admin', newPassword: 'secret123', newPasswordConfirm: 'secret123', name: 'Admin' }

const delay = ms => new Promise(resolveDelay => setTimeout(resolveDelay, ms))

async function waitFor (predicate, { timeout = 15000, label = 'condition' } = {}) {
  const started = Date.now()
  let lastError
  while (Date.now() - started < timeout) {
    try {
      if (await predicate()) return
    } catch (error) {
      lastError = error
    }
    await delay(25)
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`)
}

async function freePort () {
  const server = createServer()
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  await new Promise(resolveClose => server.close(resolveClose))
  return port
}

async function isAvailable () {
  for (const path of [join(KES, 'package.json'), join(KES, 'build', 'server', 'main.js'), join(KES, 'build', 'client', 'index.html')]) {
    try {
      await access(path)
    } catch {
      return { ok: false, reason: `KaraokeEternal is not built at ${KES}; run npm ci && npm run build there first.` }
    }
  }

  if (Number(process.versions.node.split('.')[0]) < 22) {
    return { ok: false, reason: 'The integration test seeds KaraokeEternal via node:sqlite, which needs Node 22+.' }
  }

  return { ok: true }
}

/** Minimal cookie jar over fetch, modelling a guest browser. */
function createClient (apiBase, existingCookies = null) {
  const cookies = existingCookies ?? new Map()

  const fetchImpl = async (url, options = {}) => {
    const headers = new Headers(options.headers ?? {})
    if (cookies.size) headers.set('cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '))

    const response = await fetch(url, { ...options, headers })

    for (const line of response.headers.getSetCookie?.() ?? []) {
      const pair = line.split(';')[0]
      const index = pair.indexOf('=')
      const name = pair.slice(0, index)
      const value = pair.slice(index + 1)
      if (value === '') cookies.delete(name)
      else cookies.set(name, value)
    }

    return response
  }

  return {
    cookies,
    fetchImpl,
    api: createGuestApi({ base: apiBase, fetchImpl }),
    cookieHeader: () => [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
  }
}

function connectSocket ({ socketBase, socketPath, cookie, libraryVersion }) {
  return io(socketBase, {
    path: socketPath,
    transports: ['polling'],
    reconnection: false,
    forceNew: true,
    timeout: 10000,
    extraHeaders: cookie ? { cookie } : {},
    query: Number.isFinite(libraryVersion) ? { library: String(libraryVersion) } : {},
  })
}

function createGuestHarness ({ apiBase, socketBase, socketPath, roomId }) {
  const client = createClient(apiBase)
  const sockets = []
  const notices = []

  const session = createGuestSession({
    api: client.api,
    connect: (options) => {
      const socket = connectSocket({ socketBase, socketPath, cookie: client.cookieHeader(), ...options })
      sockets.push(socket)
      return socket
    },
    roomId,
    onNotice: notice => notices.push(notice),
  })

  return { client, session, sockets, notices }
}

function queueSummary (queue) {
  if (!queue?.entities) return []
  return (queue.result ?? []).map((queueId) => {
    const entry = queue.entities[queueId]
    return entry ? `${entry.songId}:${entry.userDisplayName}` : `${queueId}:missing`
  })
}

function observe (state, notices) {
  return {
    room: state.room && { roomId: state.room.roomId, name: state.room.name, hasPassword: state.room.hasPassword },
    guest: state.guest && {
      isGuest: state.guest.isGuest,
      roomId: state.guest.roomId,
      name: state.guest.name,
    },
    catalog: state.catalog ? state.catalog.songs.map(song => `${song.artist} - ${song.title}`) : [],
    queue: queueSummary(state.queue),
    confirmations: notices.filter(notice => notice.kind === 'success').map(notice => notice.message),
  }
}

const availability = await isAvailable()

if (!availability.ok) {
  test('KaraokeEternal guest integration', { skip: availability.reason }, () => {})
} else {
  let kes
  let kesBase
  let kesOutput = ''
  let dataDir
  let pkServer
  let pkBase
  let admin
  let guestRoleId
  let rooms = {}
  let songIds = {}
  const socketsToClose = []

  before(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'pke-kes-'))
    const port = await freePort()
    kesBase = `http://127.0.0.1:${port}/`
    const apiBase = `${kesBase}api`

    kes = spawn(process.execPath, [
      join(KES, 'build', 'server', 'main.js'),
      '--data', dataDir,
      '--port', String(port),
    ], {
      cwd: KES,
      env: { ...process.env, NODE_ENV: 'production', KES_SERVER_CONSOLE_LEVEL: '3' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    kes.stdout.on('data', (chunk) => {
      kesOutput += chunk.toString()
    })
    kes.stderr.on('data', (chunk) => {
      kesOutput += chunk.toString()
    })

    await waitFor(async () => {
      try {
        const response = await fetch(`${apiBase}/rooms`)
        return response.ok
      } catch {
        return false
      }
    }, { timeout: 30000, label: 'KaraokeEternal to start' }).catch((error) => {
      throw new Error(`${error.message}\n${kesOutput}`)
    })

    admin = createClient(apiBase)
    const setupResponse = await admin.fetchImpl(`${apiBase}/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ADMIN),
    })
    const setupText = await setupResponse.text()
    assert.equal(setupResponse.status, 200, `setup failed: ${setupText}`)

    const prefsResponse = await admin.fetchImpl(`${apiBase}/prefs`)
    assert.equal(prefsResponse.status, 200)
    const prefs = await prefsResponse.json()
    guestRoleId = prefs.roles.result.find(id => prefs.roles.entities[id].name === 'guest')
    assert.ok(guestRoleId, 'KaraokeEternal exposes a guest role')

    const allowGuests = { roles: { [guestRoleId]: { allowNew: true } } }

    const updateRoom = await admin.fetchImpl(`${apiBase}/rooms/1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Room One', status: 'open', prefs: allowGuests }),
    })
    assert.equal(updateRoom.status, 200, await updateRoom.clone().text())
    await updateRoom.arrayBuffer()

    for (const [name, allowNew, status, password] of [
      ['Room Two', true, 'open'],
      ['Closing Room', true, 'open'],
      ['No Guests', false, 'open'],
      ['Locked Room', true, 'open', 'roompass1'],
    ]) {
      const response = await admin.fetchImpl(`${apiBase}/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          status,
          ...(password ? { password } : {}),
          prefs: { roles: { [guestRoleId]: { allowNew } } },
        }),
      })
      assert.equal(response.status, 200, await response.clone().text())
      const list = await response.json()
      const id = list.result.find(roomId => list.entities[roomId].name === name)
      assert.ok(id, `created room ${name}`)
      rooms[name] = id
    }

    rooms['Room One'] = 1

    // Seed a small catalog directly: the media scanner is not part of this
    // feature, and the guest only needs library/PUSH.
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(dataDir, 'database.sqlite3'))
    const pathResult = db.prepare('INSERT INTO paths (path, priority, data) VALUES (?, 0, ?)').run('C:/karaoke', '{}')
    const pathId = Number(pathResult.lastInsertRowid)

    const artistIds = new Map()
    const addSong = (artist, title, duration) => {
      let artistId = artistIds.get(artist)

      if (!artistId) {
        const artistResult = db.prepare('INSERT INTO artists (name, nameNorm) VALUES (?, ?)')
          .run(artist, artist.toLowerCase())
        artistId = Number(artistResult.lastInsertRowid)
        artistIds.set(artist, artistId)
      }

      const songResult = db.prepare('INSERT INTO songs (artistId, title, titleNorm) VALUES (?, ?, ?)')
        .run(artistId, title, title.toLowerCase())
      const songId = Number(songResult.lastInsertRowid)
      db.prepare('INSERT INTO media (songId, pathId, relPath, duration) VALUES (?, ?, ?, ?)')
        .run(songId, pathId, `${artist} - ${title}.mp3`, duration)
      return songId
    }

    songIds = {
      heyJude: addSong('The Beatles', 'Hey Jude', 431),
      twist: addSong('The Beatles', 'Twist and Shout', 165),
      rhapsody: addSong('Queen', 'Bohemian Rhapsody', 354),
    }
    db.close()

    pkServer = createServer(createHandler({ roomServer: kesBase }))
    await new Promise(resolveListen => pkServer.listen(0, '127.0.0.1', resolveListen))
    pkBase = `http://127.0.0.1:${pkServer.address().port}`
  })

  after(async () => {
    for (const socket of socketsToClose) socket.close()
    if (pkServer) await new Promise(resolveClose => pkServer.close(resolveClose))
    if (kes) {
      kes.kill()
      await new Promise((resolveExit) => {
        kes.once('exit', resolveExit)
        setTimeout(resolveExit, 5000)
      })
    }
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  })

  async function joinAndRead (harness, { name, password = '', join = true }) {
    await harness.session.start()
    if (join) await harness.session.join({ name, password })

    await waitFor(
      () => harness.session.getState().status === GUEST_STATUS.CONNECTED,
      { label: `${name} to connect` },
    )
    await waitFor(
      () => harness.session.getState().catalog !== null && harness.session.getState().queue !== null,
      { label: `${name} to receive the room state` },
    )

    return harness.session.getState()
  }

  test('the same guest flow yields the same protocol results direct and through the bridge', async () => {
    const direct = createGuestHarness({
      apiBase: `${kesBase}api`,
      socketBase: kesBase,
      socketPath: '/socket.io',
      roomId: rooms['Room One'],
    })
    const directState = await joinAndRead(direct, { name: 'Parity Guest' })

    const proxied = createGuestHarness({
      apiBase: `${pkBase}/room/api`,
      socketBase: pkBase,
      socketPath: '/room/socket.io',
      roomId: rooms['Room One'],
    })
    const proxiedState = await joinAndRead(proxied, { name: 'Parity Guest' })

    const directObservation = observe(directState, direct.notices)
    const proxiedObservation = observe(proxiedState, proxied.notices)

    assert.deepEqual(proxiedObservation.room, directObservation.room)
    assert.deepEqual(proxiedObservation.guest, directObservation.guest)
    assert.deepEqual(proxiedObservation.catalog, directObservation.catalog)
    assert.deepEqual(
      directObservation.catalog,
      ['Queen - Bohemian Rhapsody', 'The Beatles - Hey Jude', 'The Beatles - Twist and Shout'],
    )

    direct.sockets.forEach(socket => socket.close())
    proxied.sockets.forEach(socket => socket.close())
    direct.session.dispose()
    proxied.session.dispose()
  })

  test('adding a song through the bridge queues it in the original room', async () => {
    const observer = connectSocket({
      socketBase: kesBase,
      socketPath: '/socket.io',
      cookie: admin.cookieHeader(),
    })
    socketsToClose.push(observer)
    const observerActions = []
    observer.on('action', action => observerActions.push(action))
    await waitFor(() => observer.connected, { label: 'admin observer to connect' })
    await waitFor(
      () => observerActions.some(action => action.type === 'queue/PUSH'),
      { label: 'admin observer to receive the room queue' },
    )

    const guest = createGuestHarness({
      apiBase: `${pkBase}/room/api`,
      socketBase: pkBase,
      socketPath: '/room/socket.io',
      roomId: rooms['Room One'],
    })
    await joinAndRead(guest, { name: 'Queued Guest' })

    const state = guest.session.getState()
    const matches = searchCatalog(state.catalog, 'hey jude')
    assert.equal(matches.length, 1)
    assert.equal(matches[0].songId, songIds.heyJude)

    const result = guest.session.addSong(matches[0].songId)
    assert.equal(result.ok, true)
    assert.deepEqual(guest.session.getState().pending, [matches[0].songId], 'pending until the ack')

    await waitFor(
      () => guest.notices.some(notice => notice.kind === 'success'),
      { label: 'the room to acknowledge the queued song' },
    )
    assert.deepEqual(guest.session.getState().pending, [])

    await waitFor(
      () => queueSummary(guest.session.getState().queue).some(summary => summary === `${songIds.heyJude}:Queued Guest`),
      { label: 'the queue push to include the new song' },
    )

    await waitFor(() => {
      const latest = [...observerActions].reverse().find(action => action.type === 'queue/PUSH')
      return latest && queueSummary(latest.payload).some(summary => summary === `${songIds.heyJude}:Queued Guest`)
    }, { label: 'the original room to receive the queued song' })

    guest.sockets.forEach(socket => socket.close())
    guest.session.dispose()
  })

  test('the same song cannot be submitted twice while the first is pending', async () => {
    const guest = createGuestHarness({
      apiBase: `${pkBase}/room/api`,
      socketBase: pkBase,
      socketPath: '/room/socket.io',
      roomId: rooms['Room One'],
    })
    await joinAndRead(guest, { name: 'Double Tap' })

    const first = guest.session.addSong(songIds.twist)
    const second = guest.session.addSong(songIds.twist)

    assert.equal(first.ok, true)
    assert.equal(second.ok, false)
    assert.equal(second.code, 'pending')

    await waitFor(
      () => guest.notices.some(notice => notice.kind === 'success'),
      { label: 'the first submission to finish' },
    )

    const queuedTwice = queueSummary(guest.session.getState().queue)
      .filter(summary => summary === `${songIds.twist}:Double Tap`)
    assert.equal(queuedTwice.length, 1, 'only one entry was created')

    guest.sockets.forEach(socket => socket.close())
    guest.session.dispose()
  })

  test('a closed room rejects a submission with the server error', async () => {
    const guest = createGuestHarness({
      apiBase: `${pkBase}/room/api`,
      socketBase: pkBase,
      socketPath: '/room/socket.io',
      roomId: rooms['Closing Room'],
    })
    await joinAndRead(guest, { name: 'Too Late' })

    const close = await admin.fetchImpl(`${kesBase}api/rooms/${rooms['Closing Room']}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Closing Room',
        status: 'closed',
        prefs: { roles: { [guestRoleId]: { allowNew: true } } },
      }),
    })
    assert.equal(close.status, 200)
    await close.arrayBuffer()

    guest.session.addSong(songIds.heyJude)

    await waitFor(
      () => guest.notices.some(notice => notice.kind === 'error'),
      { label: 'the room to reject the submission' },
    )
    // KaraokeEternal answers a queue submission for a room it can no longer
    // see with its own message; the guest must surface it verbatim.
    assert.match(guest.notices.at(-1).message, /not found|no longer open/i)
    assert.deepEqual(guest.session.getState().pending, [])

    guest.sockets.forEach(socket => socket.close())
    guest.session.dispose()
  })

  test('a room that does not allow guests is refused with its message', async () => {
    const client = createClient(`${pkBase}/room/api`)
    const room = await client.api.getRoom(rooms['No Guests'])
    assert.equal(room.ok, true)

    const created = await client.api.createGuest({ roomId: rooms['No Guests'], name: 'Nope' })
    assert.equal(created.ok, false)
    assert.match(created.message, /not allowed/i)
  })

  test('a password-protected room requires the password from the invite', async () => {
    const client = createClient(`${pkBase}/room/api`)
    const found = await client.api.getRoom(rooms['Locked Room'])
    assert.equal(found.ok, true)
    assert.equal(found.room.hasPassword, true)

    const missing = await client.api.createGuest({ roomId: rooms['Locked Room'], name: 'No Password' })
    assert.equal(missing.ok, false)
    assert.match(missing.message, /password/i)

    const wrong = await client.api.createGuest({
      roomId: rooms['Locked Room'],
      name: 'Wrong Password',
      password: 'wrong-password',
    })
    assert.equal(wrong.ok, false)
    assert.match(wrong.message, /password/i)

    const guest = createGuestHarness({
      apiBase: `${pkBase}/room/api`,
      socketBase: pkBase,
      socketPath: '/room/socket.io',
      roomId: rooms['Locked Room'],
    })
    const state = await joinAndRead(guest, { name: 'Locked Guest', password: 'roompass1' })
    assert.equal(state.room.hasPassword, true)
    assert.equal(state.guest.name, 'Locked Guest')
    assert.ok(state.catalog.songs.length > 0)

    guest.sockets.forEach(socket => socket.close())
    guest.session.dispose()
  })

  test('a refresh reuses the guest session and keeps the room queue', async () => {
    const first = createGuestHarness({
      apiBase: `${pkBase}/room/api`,
      socketBase: pkBase,
      socketPath: '/room/socket.io',
      roomId: rooms['Room One'],
    })
    const firstState = await joinAndRead(first, { name: 'Refresh Guest' })
    const userId = firstState.guest.userId

    first.session.addSong(songIds.heyJude)
    await waitFor(() => first.notices.some(notice => notice.kind === 'success'), { label: 'first add' })
    first.sockets.forEach(socket => socket.close())
    first.session.dispose()

    const usersBefore = await (await admin.fetchImpl(`${kesBase}api/users`)).json()

    // Same browser after a reload: the httpOnly guest cookie is still there.
    const refreshedClient = createClient(`${pkBase}/room/api`, first.client.cookies)
    const refreshedSockets = []
    const refreshedNotices = []
    const refreshedSession = createGuestSession({
      api: refreshedClient.api,
      connect: (options) => {
        const socket = connectSocket({
          socketBase: pkBase,
          socketPath: '/room/socket.io',
          cookie: refreshedClient.cookieHeader(),
          ...options,
        })
        refreshedSockets.push(socket)
        return socket
      },
      roomId: rooms['Room One'],
      onNotice: notice => refreshedNotices.push(notice),
    })

    const state = await joinAndRead(
      { session: refreshedSession, notices: refreshedNotices, sockets: refreshedSockets },
      { name: 'Refresh Guest', join: false },
    )

    assert.equal(state.guest.userId, userId, 'the same guest was reused')
    assert.ok(
      queueSummary(state.queue).some(summary => summary === `${songIds.heyJude}:Refresh Guest`),
      'the queue came back after the refresh',
    )

    const usersAfter = await (await admin.fetchImpl(`${kesBase}api/users`)).json()
    assert.equal(usersAfter.result.length, usersBefore.result.length, 'no extra guest account was created')

    refreshedSockets.forEach(socket => socket.close())
    refreshedSession.dispose()
  })

  test('a reconnect restores the room state without losing the room', async () => {
    const guest = createGuestHarness({
      apiBase: `${pkBase}/room/api`,
      socketBase: pkBase,
      socketPath: '/room/socket.io',
      roomId: rooms['Room One'],
    })
    await joinAndRead(guest, { name: 'Flaky Network' })

    const socket = guest.sockets.at(-1)
    socket.disconnect()
    await waitFor(
      () => guest.session.getState().status === GUEST_STATUS.RECONNECTING,
      { label: 'the guest to notice the drop' },
    )

    socket.connect()
    await waitFor(
      () => guest.session.getState().status === GUEST_STATUS.CONNECTED,
      { label: 'the guest to reconnect' },
    )
    await waitFor(
      () => guest.session.getState().queue !== null && guest.session.getState().queue.result.length > 0,
      { label: 'the room queue to be pushed again' },
    )
    assert.equal(guest.session.getState().room.name, 'Room One')
    assert.equal(guest.session.getState().guest.name, 'Flaky Network')

    guest.sockets.forEach(s => s.close())
    guest.session.dispose()
  })

  test('two rooms in the same server do not share queue updates', async () => {
    const one = createGuestHarness({
      apiBase: `${pkBase}/room/api`,
      socketBase: pkBase,
      socketPath: '/room/socket.io',
      roomId: rooms['Room One'],
    })
    await joinAndRead(one, { name: 'Room One Guest' })
    const before = one.session.getState().queue.result.length

    const two = createGuestHarness({
      apiBase: `${pkBase}/room/api`,
      socketBase: pkBase,
      socketPath: '/room/socket.io',
      roomId: rooms['Room Two'],
    })
    await joinAndRead(two, { name: 'Room Two Guest' })
    assert.equal(two.session.getState().room.name, 'Room Two')

    two.session.addSong(songIds.rhapsody)
    await waitFor(() => two.notices.some(notice => notice.kind === 'success'), { label: 'room two add' })
    await waitFor(
      () => queueSummary(two.session.getState().queue).some(summary => summary === `${songIds.rhapsody}:Room Two Guest`),
      { label: 'room two queue' },
    )

    await delay(400)
    assert.equal(one.session.getState().queue.result.length, before, 'room one queue is untouched')
    assert.ok(
      !queueSummary(one.session.getState().queue).some(summary => summary.endsWith(':Room Two Guest')),
      'room one never received the other room\'s submission',
    )

    one.sockets.forEach(socket => socket.close())
    two.sockets.forEach(socket => socket.close())
    one.session.dispose()
    two.session.dispose()
  })

  test('contracted endpoints behave identically direct and through the bridge', async () => {
    const direct = createClient(`${kesBase}api`)
    const proxied = createClient(`${pkBase}/room/api`)

    const directRoom = await direct.fetchImpl(`${kesBase}api/rooms/${rooms['Room One']}`)
    const proxiedRoom = await proxied.fetchImpl(`${pkBase}/room/api/rooms/${rooms['Room One']}`)
    assert.equal(proxiedRoom.status, directRoom.status)
    assert.deepEqual(await proxiedRoom.json(), await directRoom.json())

    const directAnonymous = await direct.fetchImpl(`${kesBase}api/user`)
    const proxiedAnonymous = await proxied.fetchImpl(`${pkBase}/room/api/user`)
    assert.equal(proxiedAnonymous.status, 401)
    assert.equal(directAnonymous.status, proxiedAnonymous.status)
    assert.equal(await proxiedAnonymous.text(), await directAnonymous.text())
  })
}
