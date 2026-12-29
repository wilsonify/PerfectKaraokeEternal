/*
 * KaraokeEternal guest session.
 *
 * The guest page must use the real room server's protocol:
 *  - GET  `api/rooms/:roomId` to confirm the room is open and show its name
 *  - GET  `api/user` to reuse a guest session (the session cookie is httpOnly)
 *  - POST `api/user` (multipart) with role=guest to join
 *  - Socket.IO `library/PUSH` for the catalog, `queue/PUSH` for the queue
 *  - emit `server/QUEUE_ADD` and show success only for its acknowledgement
 *
 * `createGuestApi` handles the HTTP side and `createGuestSession` the state
 * machine. Both accept injected transports so the behaviour can be tested
 * without a browser; `guest.js` supplies the DOM.
 */

import { buildCatalog } from './catalog.js'

export const GUEST_STATUS = Object.freeze({
  IDLE: 'idle',
  CHECKING: 'checking',
  NEED_NAME: 'need-name',
  JOINING: 'joining',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  RECONNECTING: 'reconnecting',
  ERROR: 'error',
})

const QUEUE_ADD = 'server/QUEUE_ADD'
const QUEUE_ADD_SUCCESS = 'server/QUEUE_ADD_SUCCESS'
const QUEUE_ADD_ERROR = 'server/QUEUE_ADD_ERROR'
const LIBRARY_PUSH = 'library/PUSH'
const QUEUE_PUSH = 'queue/PUSH'
const SOCKET_AUTH_ERROR = 'user/SOCKET_AUTH_ERROR'
const NAME_MIN_LENGTH = 2
const NAME_MAX_LENGTH = 50
const MESSAGE_MAX_LENGTH = 300

const NETWORK_MESSAGE = 'Cannot reach the room server. Check your connection and try again.'

function stripHtmlTags (text) {
  let result = ''
  let index = 0

  while (index < text.length) {
    const tagStart = text.indexOf('<', index)
    if (tagStart === -1) {
      result += text.slice(index)
      break
    }

    result += text.slice(index, tagStart)
    const tagEnd = text.indexOf('>', tagStart + 1)
    if (tagEnd === -1) {
      result += text.slice(tagStart)
      break
    }

    result += ' '
    index = tagEnd + 1
  }

  return result
}

function cleanMessage (text, status, retryAfter) {
  let message = String(text ?? '').trim()

  // Koa answers with plain text, but never render markup even if a proxy or a
  // future server change sends HTML.
  if (message.startsWith('<')) {
    message = stripHtmlTags(message).replace(/\s+/g, ' ').trim()
  }

  if (!message) {
    if (status === 401) message = 'The room did not accept that guest sign-in.'
    else if (status === 404) message = 'The room server does not have that page.'
    else if (status === 413) message = 'That request was too large.'
    else if (status === 429) message = 'Too many attempts. Please wait a moment and try again.'
    else if (status === 503) message = 'The room bridge is not configured on this server.'
    else message = 'The room server rejected the request.'
  }

  if (status === 429 && retryAfter) message = `${message} Try again in ${retryAfter} seconds.`

  return message.slice(0, MESSAGE_MAX_LENGTH)
}

/**
 * HTTP API for the guest page. `base` is the bridged API root, relative in the
 * browser (`/room/api`) or absolute in tests.
 */
export function createGuestApi ({ base = '/room/api', fetchImpl } = {}) {
  const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args))

  async function request (method, path, { body, headers } = {}) {
    let response

    try {
      response = await doFetch(`${base}${path}`, {
        method,
        body,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
      })
    } catch {
      return { ok: false, code: 'network', message: NETWORK_MESSAGE }
    }

    const expired = response.headers?.get?.('X-Session-Expired') === '1'
    const retryAfter = Number(response.headers?.get?.('Retry-After')) || null
    let text = ''

    try {
      text = await response.text()
    } catch {
      text = ''
    }

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        code: expired ? 'session-expired' : 'rejected',
        message: cleanMessage(text, response.status, retryAfter),
      }
    }

    if (!text) return { ok: true, data: null }

    try {
      return { ok: true, data: JSON.parse(text) }
    } catch {
      return { ok: false, code: 'bad-response', status: response.status, message: 'The room server sent an unreadable response.' }
    }
  }

  async function getRoom (roomId) {
    const response = await request('GET', `/rooms/${roomId}`)

    if (!response.ok) return response

    const result = response.data?.result
    const entities = response.data?.entities
    const room = Array.isArray(result) && entities ? entities[roomId] : null

    if (!Array.isArray(result) || !result.includes(roomId) || !room) {
      return {
        ok: false,
        code: 'room-unavailable',
        message: 'That room is not open. It may have been closed, or the invitation is old.',
      }
    }

    return {
      ok: true,
      room: {
        roomId: Number(room.roomId ?? roomId),
        name: typeof room.name === 'string' && room.name.trim() ? room.name.trim() : `Room ${roomId}`,
        status: room.status,
        hasPassword: room.hasPassword === true,
      },
    }
  }

  async function getSession () {
    const response = await request('GET', '/user')

    if (response.ok && response.data && typeof response.data === 'object') {
      return { ok: true, user: response.data }
    }

    if (response.ok) return { ok: false, code: 'bad-response', message: 'The room server sent an unreadable session.' }

    if (response.code === 'session-expired') return { ok: false, code: 'session-expired', message: 'Your guest session expired.' }
    if (response.status === 401) return { ok: false, code: 'signed-out' }

    return response
  }

  async function createGuest ({ roomId, name, password }) {
    const body = new FormData()
    body.append('name', name)
    body.append('roomId', String(roomId))
    body.append('role', 'guest')

    if (typeof password === 'string' && password !== '') body.append('roomPassword', password)

    const response = await request('POST', '/user', { body })

    if (!response.ok) {
      if (response.code === 'network') return response
      return {
        ok: false,
        status: response.status,
        code: 'join-rejected',
        message: response.message,
      }
    }

    if (!response.data || typeof response.data.userId !== 'number') {
      return { ok: false, code: 'bad-response', message: 'The room server did not confirm the guest account.' }
    }

    return { ok: true, user: response.data }
  }

  async function logout () {
    await request('POST', '/logout')
  }

  return { getRoom, getSession, createGuest, logout }
}

/**
 * Socket.IO factory used by the browser. `socket.io.min.js` exposes `io` on the
 * page; long-polling is deliberate because the guest bridge is HTTP-only.
 */
export function connectToRoom ({ libraryVersion } = {}) {
  const io = globalThis.io
  if (typeof io !== 'function') throw new Error('The Socket.IO client is not loaded.')

  return io({
    path: '/room/socket.io',
    transports: ['polling'],
    reconnection: true,
    reconnectionDelay: 800,
    reconnectionDelayMax: 8000,
    timeout: 12000,
    query: Number.isFinite(libraryVersion) ? { library: String(libraryVersion) } : {},
  })
}

/**
 * Guest join and queue state machine.
 *
 * `connect` receives `{ libraryVersion }` and returns a Socket.IO client-like
 * object (`on`, `emit`, `close`). Tests inject a fake; the browser passes
 * `connectToRoom`.
 */
export function createGuestSession ({
  api,
  connect,
  roomId,
  connectImpl = connect ?? connectToRoom,
  onState = () => {},
  onNotice = () => {},
  pendingTimeoutMs = 12000,
  timers = { setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args) },
  now = () => Date.now(),
} = {}) {
  const listeners = new Set()
  const pending = new Map()
  const joined = { name: '', password: '' }
  let state = {
    status: GUEST_STATUS.IDLE,
    room: null,
    guest: null,
    catalog: null,
    queue: null,
    lastAdded: null,
    error: null,
    libraryLoading: true,
  }
  let socket = null
  let fatal = false
  let disposed = false

  function snapshot () {
    return {
      ...state,
      pending: [...pending.keys()],
    }
  }

  function emitState () {
    if (disposed) return
    const next = snapshot()
    for (const listener of listeners) listener(next)
    onState(next)
  }

  function setState (patch) {
    state = { ...state, ...patch }
    emitState()
  }

  function notify (kind, message) {
    if (!disposed) onNotice({ kind, message })
  }

  function subscribe (listener) {
    listeners.add(listener)
    listener(snapshot())
    return () => listeners.delete(listener)
  }

  function closeSocket () {
    if (!socket) return
    const current = socket
    socket = null
    try {
      current.removeAllListeners?.()
      current.close()
    } catch {
      // A socket that is already closed is fine.
    }
  }

  function clearPending () {
    for (const entry of pending.values()) timers.clearTimeout(entry.timer)
    pending.clear()
  }

  function handleAction (action) {
    if (!action || typeof action.type !== 'string') return

    if (action.type === LIBRARY_PUSH) {
      const catalog = buildCatalog(action.payload)
      setState({ catalog, libraryLoading: false })
      return
    }

    if (action.type === QUEUE_PUSH) {
      setState({ queue: action.payload })
      return
    }

    if (action.type === SOCKET_AUTH_ERROR) {
      fatal = true
      closeSocket()
      clearPending()
      setState({
        status: GUEST_STATUS.ERROR,
        error: { code: 'session-expired', message: 'Your guest session has expired. Rejoin the room to keep queueing songs.' },
      })
    }
  }

  function openSocket () {
    closeSocket()
    fatal = false

    let client
    try {
      client = connectImpl({ libraryVersion: state.catalog?.version })
    } catch (error) {
      setState({
        status: GUEST_STATUS.ERROR,
        error: { code: 'socket', message: error?.message ?? 'Could not connect to the room.' },
      })
      return
    }

    socket = client

    client.on('connect', () => {
      if (disposed || fatal) return
      setState({ status: GUEST_STATUS.CONNECTED, error: null })
    })

    client.on('disconnect', () => {
      if (disposed || fatal) return
      setState({ status: GUEST_STATUS.RECONNECTING })
    })

    client.on('connect_error', () => {
      if (disposed || fatal) return
      setState({
        status: GUEST_STATUS.RECONNECTING,
        error: { code: 'network', message: 'Cannot reach the room. Retrying…' },
      })
    })

    client.on('action', handleAction)
  }

  async function start () {
    if (disposed) return
    fatal = false
    closeSocket()
    clearPending()
    setState({ status: GUEST_STATUS.CHECKING, error: null, libraryLoading: true })

    const roomResult = await api.getRoom(roomId)

    if (disposed) return

    if (!roomResult.ok) {
      setState({ status: GUEST_STATUS.ERROR, error: { code: roomResult.code, message: roomResult.message } })
      return
    }

    setState({ room: roomResult.room })

    const session = await api.getSession()

    if (disposed) return

    if (session.ok && Number(session.user?.roomId) === Number(roomId)) {
      setState({ guest: session.user, status: GUEST_STATUS.CONNECTING })
      openSocket()
      return
    }

    setState({
      status: GUEST_STATUS.NEED_NAME,
      guest: null,
      notice: session.ok
        ? 'You are already in another room. Joining this room creates a separate guest.'
        : null,
    })
  }

  async function join ({ name, password = '' } = {}) {
    const cleanName = String(name ?? '').trim()

    if (cleanName.length < NAME_MIN_LENGTH || cleanName.length > NAME_MAX_LENGTH) {
      const error = { code: 'name', message: `Display name must have ${NAME_MIN_LENGTH}–${NAME_MAX_LENGTH} characters.` }
      setState({ error })
      return { ok: false, ...error }
    }

    if (state.status === GUEST_STATUS.JOINING || state.status === GUEST_STATUS.CHECKING) {
      return { ok: false, code: 'busy', message: 'Already joining the room.' }
    }

    joined.name = cleanName
    joined.password = String(password ?? '')
    fatal = false
    setState({ status: GUEST_STATUS.JOINING, error: null })

    // A session for a different room cannot submit to this one.
    const session = await api.getSession()

    if (session.ok && Number(session.user?.roomId) !== Number(roomId)) await api.logout()

    const created = await api.createGuest({ roomId, name: cleanName, password: joined.password })

    if (disposed) return created

    if (!created.ok) {
      setState({ status: GUEST_STATUS.NEED_NAME, error: created })
      return created
    }

    setState({ guest: created.user, status: GUEST_STATUS.CONNECTING, error: null })
    openSocket()
    return { ok: true }
  }

  async function rejoin () {
    if (!joined.name) return start()

    fatal = false
    closeSocket()
    clearPending()
    setState({ error: null })
    await api.logout()
    return join({ name: joined.name, password: joined.password })
  }

  function reject (code, message) {
    return { ok: false, code, message }
  }

  function addSong (songId) {
    const id = Number(songId)

    if (!Number.isSafeInteger(id) || id < 1) {
      return reject('unknown-song', 'That song is not in this room’s catalog.')
    }
    if (state.status !== GUEST_STATUS.CONNECTED || !socket) {
      return reject('offline', 'You are not connected to the room yet.')
    }

    const song = state.catalog?.songs.find(entry => entry.songId === id)

    if (!song) {
      return reject('unknown-song', 'That song is not in this room’s catalog.')
    }
    if (pending.has(id)) {
      return reject('pending', `“${song.title}” is already being added.`)
    }

    const timer = timers.setTimeout(() => {
      const entry = pending.get(id)
      if (!entry) return
      pending.delete(id)
      setState({})
      notify('error', `The room did not confirm “${entry.title}”. Try again.`)
    }, pendingTimeoutMs)

    pending.set(id, { timer, title: song.title })
    setState({})

    const ack = (response) => {
      const entry = pending.get(id)
      if (!entry) return

      pending.delete(id)
      timers.clearTimeout(entry.timer)
      setState({})

      if (response && response.type === QUEUE_ADD_SUCCESS) {
        setState({ lastAdded: { songId: id, title: song.title, at: now() } })
        notify('success', `Added “${song.title}” to the queue.`)
        return
      }

      const message = typeof response?.error === 'string' && response.error.trim()
        ? response.error
        : 'The room rejected that song.'

      notify('error', message)
    }

    try {
      socket.emit('action', { type: QUEUE_ADD, payload: { songId: id } }, ack)
    } catch {
      pending.delete(id)
      timers.clearTimeout(timer)
      setState({})
      return reject('offline', 'The connection dropped before the song could be sent.')
    }

    return { ok: true, song }
  }

  function dispose () {
    disposed = true
    clearPending()
    closeSocket()
    listeners.clear()
  }

  return {
    start,
    join,
    rejoin,
    addSong,
    dispose,
    subscribe,
    getState: snapshot,
  }
}

export { QUEUE_ADD, QUEUE_ADD_SUCCESS, QUEUE_ADD_ERROR, LIBRARY_PUSH, QUEUE_PUSH }
