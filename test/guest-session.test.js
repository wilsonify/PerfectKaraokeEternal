import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGuestApi, createGuestSession, GUEST_STATUS } from '../js/guest/session.js'

const LIBRARY = {
  version: 1700000000000,
  artists: {
    result: [1],
    entities: { 1: { artistId: 1, name: 'The Beatles', songIds: [11, 12] } },
  },
  songs: {
    result: [11, 12],
    entities: {
      11: { songId: 11, artistId: 1, title: 'Hey Jude', duration: 431, numMedia: 1 },
      12: { songId: 12, artistId: 1, title: 'Twist and Shout', duration: 165, numMedia: 1 },
    },
  },
}

const QUEUE_PUSH = 'queue/PUSH'
const LIBRARY_PUSH = 'library/PUSH'
const AUTH_ERROR = 'user/SOCKET_AUTH_ERROR'
const ADD_SUCCESS = 'server/QUEUE_ADD_SUCCESS'
const ADD_ERROR = 'server/QUEUE_ADD_ERROR'

function fakeTimers () {
  let nextId = 1
  const timers = new Map()
  return {
    setTimeout (fn) {
      const id = nextId++
      timers.set(id, fn)
      return id
    },
    clearTimeout (id) {
      timers.delete(id)
    },
    runAll () {
      for (const [id, fn] of [...timers]) {
        timers.delete(id)
        fn()
      }
    },
    get size () {
      return timers.size
    },
  }
}

function fakeSocket () {
  const handlers = new Map()
  const socket = {
    emitted: [],
    closed: false,
    on (event, handler) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(handler)
    },
    emit (event, payload, ack) {
      socket.emitted.push({ event, payload, ack })
    },
    close () {
      socket.closed = true
    },
    removeAllListeners () {
      handlers.clear()
    },
    trigger (event, ...args) {
      for (const handler of handlers.get(event) ?? []) handler(...args)
    },
    get handlerCount () {
      return [...handlers.values()].reduce((total, list) => total + list.length, 0)
    },
  }
  return socket
}

function fakeApi (overrides = {}) {
  const calls = { getRoom: [], getSession: 0, createGuest: [], logout: 0 }
  return {
    calls,
    async getRoom (roomId) {
      calls.getRoom.push(roomId)
      return { ok: true, room: { roomId, name: 'Room One', hasPassword: false } }
    },
    async getSession () {
      calls.getSession += 1
      return { ok: false, code: 'signed-out' }
    },
    async createGuest (request) {
      calls.createGuest.push(request)
      return { ok: true, user: { userId: 7, name: request.name, roomId: request.roomId, isGuest: true } }
    },
    async logout () {
      calls.logout += 1
    },
    ...overrides,
  }
}

function setup ({ api = fakeApi(), connect, roomId = 1 } = {}) {
  const timers = fakeTimers()
  const sockets = []
  const connectCalls = []
  const notices = []
  const states = []

  const session = createGuestSession({
    api,
    connect: connect ?? ((options) => {
      connectCalls.push(options)
      const socket = fakeSocket()
      sockets.push(socket)
      return socket
    }),
    roomId,
    timers,
    pendingTimeoutMs: 1000,
    onNotice: notice => notices.push(notice),
  })

  session.subscribe(state => states.push(state))

  return {
    api,
    session,
    timers,
    sockets,
    connectCalls,
    notices,
    states,
    lastState: () => states.at(-1),
    socket: () => sockets.at(-1),
  }
}

async function connectGuest (context, { name = 'Ada' } = {}) {
  await context.session.start()
  await context.session.join({ name })
  const socket = context.socket()
  socket.trigger('connect')
  socket.trigger('action', { type: LIBRARY_PUSH, payload: LIBRARY })
  socket.trigger('action', { type: QUEUE_PUSH, payload: { result: [], entities: {} } })
  return socket
}

test('a valid room asks for a display name before joining', async () => {
  const context = setup()
  await context.session.start()

  assert.equal(context.lastState().status, GUEST_STATUS.NEED_NAME)
  assert.equal(context.lastState().room.name, 'Room One')
  assert.equal(context.api.calls.createGuest.length, 0)
  assert.equal(context.sockets.length, 0)
})

test('an unavailable or closed room shows an error and never joins', async () => {
  const context = setup({
    api: fakeApi({
      async getRoom () {
        return { ok: false, code: 'room-unavailable', message: 'That room is not open.' }
      },
    }),
  })

  await context.session.start()

  assert.equal(context.lastState().status, GUEST_STATUS.ERROR)
  assert.equal(context.lastState().error.code, 'room-unavailable')
  assert.equal(context.lastState().error.message, 'That room is not open.')
  assert.equal(context.api.calls.getSession, 0)
})

test('joining creates a guest and connects to the room', async () => {
  const context = setup()
  await connectGuest(context)

  assert.deepEqual(context.api.calls.createGuest[0], { roomId: 1, name: 'Ada', password: '' })
  assert.equal(context.lastState().status, GUEST_STATUS.CONNECTED)
  assert.equal(context.lastState().guest.name, 'Ada')
  assert.equal(context.lastState().catalog.songs.length, 2)
  assert.deepEqual(context.lastState().queue, { result: [], entities: {} })
})

test('a rejected guest sign-up keeps the room and shows the server message', async () => {
  const message = 'New "guest" accounts are not allowed in this room'
  const context = setup({
    api: fakeApi({
      async createGuest () {
        return { ok: false, code: 'join-rejected', status: 401, message }
      },
    }),
  })

  await context.session.start()
  const result = await context.session.join({ name: 'Ada' })

  assert.equal(result.ok, false)
  assert.equal(result.message, message)
  assert.equal(context.lastState().status, GUEST_STATUS.NEED_NAME)
  assert.equal(context.lastState().error.message, message)
  assert.equal(context.lastState().room.name, 'Room One')
})

test('an invalid display name is refused before any request', async () => {
  for (const name of ['', 'A', 'x'.repeat(51)]) {
    const context = setup()
    await context.session.start()
    const result = await context.session.join({ name })

    assert.equal(result.ok, false)
    assert.equal(result.code, 'name')
    assert.equal(context.api.calls.createGuest.length, 0)
  }
})

test('the password from the invitation is sent with the sign-up', async () => {
  const context = setup()
  await context.session.start()
  await context.session.join({ name: 'Ada', password: 'letmein' })

  assert.equal(context.api.calls.createGuest[0].password, 'letmein')
})

test('adding a song is pending until the room acknowledges it', async () => {
  const context = setup()
  const socket = await connectGuest(context)

  const result = context.session.addSong(11)

  assert.equal(result.ok, true)
  assert.deepEqual(context.session.getState().pending, [11])
  assert.equal(context.session.getState().lastAdded, null)
  assert.equal(socket.emitted.length, 1)
  assert.deepEqual(socket.emitted[0].payload, { type: 'server/QUEUE_ADD', payload: { songId: 11 } })
  assert.equal(context.lastState().pending.length, 1)

  socket.emitted[0].ack({ type: ADD_SUCCESS })

  assert.deepEqual(context.session.getState().pending, [])
  assert.equal(context.session.getState().lastAdded.songId, 11)
  assert.equal(context.notices.at(-1).kind, 'success')
  assert.match(context.notices.at(-1).message, /Hey Jude/)
})

test('a rejected submission reports the room error and stops being pending', async () => {
  const context = setup()
  const socket = await connectGuest(context)
  context.session.addSong(12)

  socket.emitted[0].ack({ type: ADD_ERROR, error: 'Room is no longer open' })

  assert.deepEqual(context.session.getState().pending, [])
  assert.equal(context.session.getState().lastAdded, null)
  assert.equal(context.notices.at(-1).kind, 'error')
  assert.equal(context.notices.at(-1).message, 'Room is no longer open')
})

test('the same song cannot be submitted twice while it is pending', async () => {
  const context = setup()
  const socket = await connectGuest(context)

  const first = context.session.addSong(11)
  const second = context.session.addSong(11)

  assert.equal(first.ok, true)
  assert.equal(second.ok, false)
  assert.equal(second.code, 'pending')
  assert.equal(socket.emitted.length, 1)
})

test('an unknown song is refused without contacting the room', async () => {
  const context = setup()
  const socket = await connectGuest(context)

  const result = context.session.addSong(999)

  assert.equal(result.ok, false)
  assert.equal(result.code, 'unknown-song')
  assert.equal(socket.emitted.length, 0)
})

test('adding before the socket is connected is refused', async () => {
  const context = setup()
  await context.session.start()
  await context.session.join({ name: 'Ada' })

  assert.equal(context.lastState().status, GUEST_STATUS.CONNECTING)
  const result = context.session.addSong(11)
  assert.equal(result.code, 'offline')
})

test('a missing acknowledgement times out and a late acknowledgement is ignored', async () => {
  const context = setup()
  const socket = await connectGuest(context)
  context.session.addSong(11)

  context.timers.runAll()

  assert.deepEqual(context.session.getState().pending, [])
  assert.equal(context.notices.at(-1).kind, 'error')
  assert.match(context.notices.at(-1).message, /did not confirm/)

  socket.emitted[0].ack({ type: ADD_SUCCESS })
  assert.equal(context.notices.filter(notice => notice.kind === 'success').length, 0)
})

test('a dropped connection switches to reconnecting and keeps the room context', async () => {
  const context = setup()
  const socket = await connectGuest(context)
  const catalog = context.lastState().catalog

  socket.trigger('disconnect', 'transport close')
  assert.equal(context.lastState().status, GUEST_STATUS.RECONNECTING)
  assert.equal(context.lastState().room.name, 'Room One')
  assert.equal(context.lastState().guest.name, 'Ada')

  socket.trigger('connect')
  assert.equal(context.lastState().status, GUEST_STATUS.CONNECTED)
  assert.equal(context.lastState().catalog, catalog)
})

test('an expired socket session asks the guest to rejoin', async () => {
  const context = setup()
  const socket = await connectGuest(context)

  socket.trigger('action', { type: AUTH_ERROR })

  assert.equal(context.lastState().status, GUEST_STATUS.ERROR)
  assert.equal(context.lastState().error.code, 'session-expired')
  assert.equal(socket.closed, true)
})

test('a refresh reuses the existing guest instead of creating another', async () => {
  const api = fakeApi({
    async getSession () {
      this.calls.getSession += 1
      return { ok: true, user: { userId: 7, name: 'Ada', roomId: 1, isGuest: true } }
    },
  })
  const context = setup({ api })

  await context.session.start()

  assert.equal(context.api.calls.createGuest.length, 0)
  assert.equal(context.lastState().status, GUEST_STATUS.CONNECTING)
  assert.equal(context.lastState().guest.userId, 7)
  assert.equal(context.sockets.length, 1)
})

test('a guest signed in to another room must join this one explicitly', async () => {
  const api = fakeApi({
    async getSession () {
      this.calls.getSession += 1
      return { ok: true, user: { userId: 9, name: 'Other', roomId: 2, isGuest: true } }
    },
  })
  const context = setup({ api, roomId: 1 })

  await context.session.start()
  assert.equal(context.lastState().status, GUEST_STATUS.NEED_NAME)
  assert.match(context.lastState().notice, /another room/)

  await context.session.join({ name: 'Ada' })
  assert.equal(api.calls.logout, 1)
  assert.equal(api.calls.createGuest.at(-1).roomId, 1)
})

test('rejoining after an expired session signs out and creates a fresh guest', async () => {
  const context = setup()
  const socket = await connectGuest(context, { name: 'Ada' })
  socket.trigger('action', { type: AUTH_ERROR })

  await context.session.rejoin()

  assert.equal(context.api.calls.logout, 1)
  assert.equal(context.api.calls.createGuest.at(-1).name, 'Ada')
  assert.equal(context.lastState().status, GUEST_STATUS.CONNECTING)
})

test('the session can be disposed without leaving timers behind', async () => {
  const context = setup()
  const socket = await connectGuest(context)
  context.session.addSong(11)
  assert.equal(context.timers.size, 1)

  context.session.dispose()

  assert.equal(context.timers.size, 0)
  assert.equal(socket.closed, true)
})

function jsonResponse (data, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

test('the API builds the room, session, sign-up and sign-out requests', async () => {
  const requests = []
  const api = createGuestApi({
    base: 'http://room.test/room/api',
    fetchImpl: async (url, options) => {
      requests.push({ url, method: options.method, body: options.body, headers: options.headers })

      if (url.endsWith('/rooms/1')) {
        return jsonResponse({ result: [1], entities: { 1: { roomId: 1, name: 'Room One', status: 'open', hasPassword: true } } })
      }
      if (url.endsWith('/user') && options.method === 'GET') return jsonResponse({ userId: 7, roomId: 1 })
      if (url.endsWith('/user') && options.method === 'POST') return jsonResponse({ userId: 8, roomId: 1, name: 'Ada' })
      return new Response('{}', { status: 200 })
    },
  })

  const room = await api.getRoom(1)
  assert.equal(room.ok, true)
  assert.equal(room.room.hasPassword, true)

  const session = await api.getSession()
  assert.equal(session.user.userId, 7)

  const created = await api.createGuest({ roomId: 1, name: 'Ada', password: 'secret' })
  assert.equal(created.user.userId, 8)

  await api.logout()

  const signUp = requests.find(request => request.method === 'POST' && request.url.endsWith('/user'))
  assert.equal(signUp.body.get('name'), 'Ada')
  assert.equal(signUp.body.get('roomId'), '1')
  assert.equal(signUp.body.get('role'), 'guest')
  assert.equal(signUp.body.get('roomPassword'), 'secret')
  assert.equal(requests.at(-1).url, 'http://room.test/room/api/logout')
})

test('the API reports a missing room as unavailable', async () => {
  const api = createGuestApi({
    fetchImpl: async () => jsonResponse({ result: [], entities: {} }),
  })

  const result = await api.getRoom(5)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'room-unavailable')
})

test('the API maps server text, expired sessions and connection failures', async () => {
  const rejected = createGuestApi({
    fetchImpl: async () => new Response('Room password is required', { status: 401 }),
  })
  const notAllowed = await rejected.getRoom(1)
  assert.equal(notAllowed.ok, false)
  assert.equal(notAllowed.message, 'Room password is required')

  const limited = createGuestApi({
    fetchImpl: async () => new Response('Too many attempts.', { status: 429, headers: { 'retry-after': '30' } }),
  })
  const throttled = await limited.createGuest({ roomId: 1, name: 'Ada' })
  assert.equal(throttled.ok, false)
  assert.match(throttled.message, /30 seconds/)

  const expired = createGuestApi({
    fetchImpl: async () => new Response('Unauthorized', { status: 401, headers: { 'x-session-expired': '1' } }),
  })
  const session = await expired.getSession()
  assert.equal(session.code, 'session-expired')

  const offline = createGuestApi({
    fetchImpl: async () => { throw new Error('offline') },
  })
  const network = await offline.getRoom(1)
  assert.equal(network.code, 'network')

  const garbage = createGuestApi({
    fetchImpl: async () => new Response('<html>oops</html>', { status: 200 }),
  })
  const bad = await garbage.getRoom(1)
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'bad-response')
})

test('the API strips HTML tags without a backtracking regular expression', async () => {
  const markup = createGuestApi({
    fetchImpl: async () => new Response('<b>Denied</b> <script>alert(1)</script>', { status: 403 }),
  })
  const stripped = await markup.getRoom(1)
  assert.equal(stripped.ok, false)
  assert.equal(stripped.message, 'Denied alert(1)')

  const unclosed = createGuestApi({
    fetchImpl: async () => new Response('<broken', { status: 403 }),
  })
  const raw = await unclosed.getRoom(1)
  assert.equal(raw.ok, false)
  assert.equal(raw.message, '<broken')
})
