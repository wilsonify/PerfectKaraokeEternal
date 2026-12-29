/*
 * Guest room page.
 *
 * Joins a real KaraokeEternal room over the server's own protocol and lets the
 * guest search its catalog and add songs to its queue. This module only touches
 * the page: invitation parsing, the session state machine and catalog search
 * live in sibling modules so they can be tested without a DOM.
 */
import { parseInvite } from './invite.js'
import { searchCatalog, formatDuration } from './catalog.js'
import { createGuestApi, createGuestSession, connectToRoom, GUEST_STATUS } from './session.js'

const SEARCH_DEBOUNCE_MS = 120
const TOAST_MS = 4000
const QUEUE_RENDER_LIMIT = 25

const $ = id => document.getElementById(id)

const els = {
  roomName: $('room-name'),
  roomMeta: $('room-meta'),
  connection: $('connection'),
  joinPanel: $('join-panel'),
  joinForm: $('join-form'),
  joinNote: $('join-note'),
  joinError: $('join-error'),
  joinButton: $('join-button'),
  guestName: $('guest-name'),
  passwordField: $('password-field'),
  roomPassword: $('room-password'),
  errorPanel: $('error-panel'),
  errorMessage: $('error-message'),
  retryButton: $('retry-button'),
  rejoinButton: $('rejoin-button'),
  libraryPanel: $('library-panel'),
  search: $('song-search'),
  librarySummary: $('library-summary'),
  libraryEmpty: $('library-empty'),
  songResults: $('song-results'),
  noResults: $('no-results'),
  queueCount: $('queue-count'),
  queueList: $('queue-list'),
  queueEmpty: $('queue-empty'),
  guestIdentity: $('guest-identity'),
  toast: $('toast'),
}

const invite = parseInvite(window.location.search)
let session = null
let searchTimer = null
let toastTimer = null
let resultsSignature = ''

start()

function start () {
  if (!invite.ok) {
    showInvitationError(invite.message)
    return
  }

  els.roomName.textContent = `Room ${invite.roomId}`

  if (typeof window.io !== 'function') {
    setConnection('Socket client unavailable', 'bad')
    showInvitationError('The room client did not load. Reload the page, then scan the room’s QR code again.')
    return
  }

  if (invite.passwordInvalid) {
    els.roomMeta.textContent = 'The password in this link could not be read; enter it below.'
  }

  session = createGuestSession({
    api: createGuestApi(),
    connect: connectToRoom,
    roomId: invite.roomId,
    onNotice: showToast,
  })

  wireEvents()
  session.subscribe(render)
  session.start().catch((error) => {
    console.error('Could not start the guest session.', error)
    showInvitationError('Could not start the guest session. Reload the page and try again.')
  })
}

function wireEvents () {
  els.joinForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    const name = els.guestName.value.trim()
    const password = els.roomPassword.value || invite.password

    els.joinError.hidden = true

    if (name.length < 2) {
      showJoinError('Enter the name the room should show (2–50 characters).')
      els.guestName.focus()
      return
    }

    const result = await session.join({ name, password })

    if (!result.ok && result.code !== 'busy') {
      showJoinError(result.message ?? 'The room did not accept that sign-in.')
    }
  })

  els.retryButton.addEventListener('click', () => {
    session.start()
  })

  els.rejoinButton.addEventListener('click', () => {
    els.rejoinButton.disabled = true
    session.rejoin().finally(() => {
      els.rejoinButton.disabled = false
    })
  })

  els.search.addEventListener('input', () => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      const state = session?.getState()
      if (state) renderResults(state)
    }, SEARCH_DEBOUNCE_MS)
  })

  els.songResults.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-song-id]')
    if (!button || !session) return

    const result = session.addSong(Number(button.dataset.songId))

    if (!result.ok) showToast({ kind: result.code === 'pending' ? 'info' : 'error', message: result.message })
  })
}

function render (state) {
  renderConnection(state)
  renderRoom(state)
  renderPanels(state)
  renderJoin(state)
  renderResults(state)
  renderQueue(state)
  renderIdentity(state)
}

function renderConnection (state) {
  const status = state.status

  if (status === GUEST_STATUS.CHECKING) setConnection('Checking the room…', 'pending')
  else if (status === GUEST_STATUS.NEED_NAME) setConnection('Not joined yet', 'idle')
  else if (status === GUEST_STATUS.JOINING) setConnection('Joining…', 'pending')
  else if (status === GUEST_STATUS.CONNECTING) setConnection('Connecting…', 'pending')
  else if (status === GUEST_STATUS.CONNECTED) setConnection('Connected to the room', 'ok')
  else if (status === GUEST_STATUS.RECONNECTING) setConnection('Reconnecting…', 'warn')
  else if (status === GUEST_STATUS.ERROR && state.error?.code === 'session-expired') setConnection('Session expired', 'bad')
  else if (status === GUEST_STATUS.ERROR) setConnection('Offline', 'bad')
  else setConnection('Starting…', 'idle')
}

function setConnection (text, tone) {
  els.connection.textContent = text
  els.connection.dataset.tone = tone
}

function renderRoom (state) {
  const room = state.room
  if (!room) return

  els.roomName.textContent = room.name
  els.roomMeta.textContent = [
    `Room ${room.roomId}`,
    room.hasPassword ? 'password protected' : null,
  ].filter(Boolean).join(' · ')
}

function renderPanels (state) {
  const isError = state.status === GUEST_STATUS.ERROR
  const isJoining = state.status === GUEST_STATUS.NEED_NAME || state.status === GUEST_STATUS.JOINING

  els.errorPanel.hidden = !isError
  els.joinPanel.hidden = !isJoining
  els.libraryPanel.hidden = isError || isJoining

  if (isError) {
    els.errorMessage.textContent = state.error?.message ?? 'Something went wrong.'
    const expired = state.error?.code === 'session-expired'
    els.rejoinButton.hidden = !expired
    els.retryButton.hidden = expired
  }
}

function renderJoin (state) {
  const room = state.room
  const joining = state.status === GUEST_STATUS.JOINING

  els.joinButton.disabled = joining
  els.joinButton.textContent = joining ? 'Joining…' : 'Join room'

  if (state.error && state.status === GUEST_STATUS.NEED_NAME) {
    showJoinError(state.error.message)
  }

  if (!room) return

  const needsPassword = room.hasPassword && !invite.password
  els.passwordField.hidden = !needsPassword
  els.roomPassword.required = needsPassword

  if (needsPassword && invite.passwordInvalid) {
    els.joinNote.hidden = false
    els.joinNote.textContent = 'This room needs its password; the one in the invitation could not be read.'
  } else if (invite.password && room.hasPassword) {
    els.joinNote.hidden = false
    els.joinNote.textContent = 'The room password from the invitation is filled in.'
  } else if (state.notice) {
    els.joinNote.hidden = false
    els.joinNote.textContent = state.notice
  } else {
    els.joinNote.hidden = true
  }
}

function showJoinError (message) {
  els.joinError.textContent = message
  els.joinError.hidden = false
}

function renderResults (state) {
  if (!state.catalog) {
    els.librarySummary.textContent = 'Loading songs…'
    if (resultsSignature !== '') {
      resultsSignature = ''
      els.songResults.replaceChildren()
    }
    els.noResults.hidden = true
    els.libraryEmpty.hidden = true
    return
  }

  const query = els.search.value
  const matches = searchCatalog(state.catalog, query)
  const pending = new Set(state.pending)
  const signature = [
    state.catalog.version,
    query,
    [...pending].sort((a, b) => a - b).join(','),
    state.status,
    state.lastAdded?.songId ?? '',
    matches.length,
  ].join('|')

  els.libraryEmpty.hidden = state.catalog.songs.length !== 0
  els.noResults.hidden = state.catalog.songs.length === 0 || matches.length !== 0
  els.librarySummary.textContent = summaryText(state.catalog, matches.length, query)

  if (signature === resultsSignature) return
  resultsSignature = signature

  const rows = matches.map(song => songRow(song, {
    pending: pending.has(song.songId),
    disabled: state.status !== GUEST_STATUS.CONNECTED,
    added: state.lastAdded?.songId === song.songId,
  }))

  els.songResults.replaceChildren(...rows)
}

function summaryText (catalog, matchCount, query) {
  const total = `${catalog.songs.length} ${catalog.songs.length === 1 ? 'song' : 'songs'}`
  if (!query.trim()) return total
  return `${matchCount} of ${total} match “${query.trim()}”`
}

function songRow (song, { pending, disabled, added }) {
  const item = element('li', 'song')
  const details = element('div', 'song-details')
  const title = element('span', 'song-title', song.title)
  const byline = element('span', 'song-byline', `${song.artist} · ${formatDuration(song.duration)}`)

  details.append(title, byline)

  const button = element('button', 'btn add-button', pending ? 'Adding…' : added ? 'Added' : 'Add')
  button.type = 'button'
  button.dataset.songId = String(song.songId)
  button.disabled = disabled || pending
  button.setAttribute('aria-label', `Add ${song.title} by ${song.artist} to the queue`)

  if (pending) button.setAttribute('aria-busy', 'true')

  item.append(details, button)
  return item
}

function renderQueue (state) {
  const queue = state.queue
  const songs = state.catalog?.songs ?? []
  const byId = new Map(songs.map(song => [song.songId, song]))
  const ids = Array.isArray(queue?.result) ? queue.result : []

  els.queueCount.textContent = String(ids.length)
  els.queueEmpty.hidden = ids.length !== 0

  const rows = []

  for (const queueId of ids.slice(0, QUEUE_RENDER_LIMIT)) {
    const entry = queue.entities?.[queueId]
    if (!entry) continue
    const song = byId.get(entry.songId)
    const item = element('li', 'queue-item')
    const title = element('span', 'queue-title', song?.title ?? `Song ${entry.songId}`)
    const byline = element('span', 'queue-byline', [song?.artist, entry.userDisplayName].filter(Boolean).join(' · '))
    item.append(title, byline)
    rows.push(item)
  }

  if (ids.length > QUEUE_RENDER_LIMIT) {
    rows.push(element('li', 'queue-more', `+${ids.length - QUEUE_RENDER_LIMIT} more in the queue`))
  }

  els.queueList.replaceChildren(...rows)
}

function renderIdentity (state) {
  els.guestIdentity.textContent = state.guest?.name ? `Signed in as ${state.guest.name}` : ''
}

function showToast ({ kind, message }) {
  if (!message) return

  els.toast.textContent = message
  els.toast.dataset.kind = kind ?? 'info'
  els.toast.classList.add('visible')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => els.toast.classList.remove('visible'), TOAST_MS)
}

function showInvitationError (message) {
  els.joinPanel.hidden = true
  els.libraryPanel.hidden = true
  els.errorPanel.hidden = false
  els.errorMessage.textContent = message
  els.retryButton.hidden = true
  els.rejoinButton.hidden = true
  els.roomMeta.textContent = ''
  setConnection('Invitation problem', 'bad')
}

function element (tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
