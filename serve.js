#!/usr/bin/env node
/*
 * Static file server for the karaoke player.
 *
 * The app is a plain HTML/JS/CSS bundle with no build step, so all this needs to
 * do is serve those files from the repository. Node's standard library is
 * enough; there are no dependencies to install.
 *
 * Usage: node serve.js [--port 3000] [--host 127.0.0.1] [--room-server http://localhost:8080]
 *
 * Only the application files are served (the shell, css, js and assets). The
 * server listens on loopback by default; `--host 0.0.0.0` is an explicit opt-in
 * for reaching the player from another device on the network.
 *
 * `--room-server` (or ROOM_SERVER) enables the optional guest page at /guest/.
 * The guest page joins a real KaraokeEternal room, so it needs that server's
 * httpOnly session cookie. Cookies cannot cross origins, so this server bridges
 * a small, fixed set of room endpoints to the configured KaraokeEternal server
 * instead of exposing it as a general gateway: only room lookup, guest sign-up,
 * the current session, sign-out and the Socket.IO polling endpoint are proxied.
 */
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join, normalize, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)))
const PUBLIC_FILES = new Set(['index.html', 'guest.html'])
const PUBLIC_DIRECTORIES = ['css', 'js', 'assets']
const DEFAULT_HOST = '127.0.0.1'
const ROOM_PREFIX = '/room'
const GUEST_PATHS = new Set(['/guest', '/guest/'])
const MAX_BODY_BYTES = 128 * 1024

// Requests to the room bridge are limited to what a guest needs. Neither the
// admin API nor media, prefs, provider or song-info endpoints are reachable.
const ROOM_GET_ROUTES = new Set(['api/rooms', 'api/user'])
const ROOM_POST_ROUTES = new Set(['api/user', 'api/logout'])
const FORWARDED_REQUEST_HEADERS = ['cookie', 'content-type', 'accept']
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'set-cookie', 'x-session-expired', 'retry-after']

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
}

export function parsePort (argv, env = process.env) {
  const flag = argv.indexOf('--port')
  const value = flag !== -1 ? argv[flag + 1] : env.PORT
  const port = Number(value ?? 3000)

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${value}`)
  }

  return port
}

/**
 * Network interface to listen on. Loopback is the default; passing `--host`
 * (or HOST) is the explicit opt-in for LAN access.
 */
export function parseHost (argv, env = process.env) {
  const flag = argv.indexOf('--host')
  const value = flag !== -1 ? argv[flag + 1] : env.HOST

  if (flag !== -1 && (value === undefined || value.startsWith('-'))) {
    throw new Error(`Invalid host: ${value ?? ''}`)
  }
  if (value !== undefined && (typeof value !== 'string' || value.trim() === '')) {
    throw new Error(`Invalid host: ${value}`)
  }

  return value?.trim() || DEFAULT_HOST
}

/**
 * KaraokeEternal server the guest bridge talks to, or null when the guest page
 * is disabled. The URL is operator-supplied and must be a plain http(s) origin
 * with an optional base path: no credentials, query or fragment.
 */
export function parseRoomServer (argv, env = process.env) {
  const flag = argv.indexOf('--room-server')
  const value = flag !== -1 ? argv[flag + 1] : env.ROOM_SERVER

  if (flag !== -1 && (value === undefined || value.startsWith('-'))) {
    throw new Error(`Invalid room server: ${value ?? ''}`)
  }
  if (value === undefined || String(value).trim() === '') return null

  let url
  try {
    url = new URL(String(value).trim())
  } catch {
    throw new Error(`Invalid room server: ${value}`)
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Invalid room server: ${value}`)
  }
  if (url.username || url.password) {
    throw new Error(`Invalid room server: ${value}`)
  }
  if (url.search || url.hash) {
    throw new Error(`Invalid room server: ${value}`)
  }

  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

function isPublicFile (target) {
  const path = relative(ROOT, target).split(sep).join('/')
  if (PUBLIC_FILES.has(path)) return true
  return PUBLIC_DIRECTORIES.some(directory => path.startsWith(`${directory}/`))
}

/**
 * Resolve a request path to a file inside ROOT. Returns `{ status, path }`;
 * status is 200 only for the application's own files. Anything else inside the
 * repository (tests, docs, .git, node_modules) is reported as 404 so the
 * server does not expose unrelated files.
 */
export function resolvePath (urlPath) {
  let decoded
  try {
    // Treat backslashes as separators on every platform so Windows-style
    // traversal is rejected consistently, including percent-encoded ones.
    decoded = decodeURIComponent(String(urlPath).split('?')[0]).replace(/\\/g, '/')
  } catch {
    // Malformed percent-encoding (e.g. "%zz")
    return { status: 400 }
  }

  // The guest page is one document with client-side state; its invitation
  // parameters travel in the query string, which was stripped above.
  if (GUEST_PATHS.has(decoded)) return { status: 200, path: join(ROOT, 'guest.html') }

  const target = normalize(join(ROOT, decoded === '/' ? 'index.html' : decoded))

  if (target !== ROOT && !target.startsWith(ROOT + sep)) return { status: 403 }
  if (target === ROOT || !isPublicFile(target)) return { status: 404 }
  return { status: 200, path: target }
}

/**
 * Map a `/room/...` request to the allowlisted endpoint it may reach.
 * Returns `{ endpoint }`, or `{ status }` when the request is not allowed.
 */
export function resolveRoomRoute (pathname, method) {
  if (typeof pathname !== 'string' || !pathname.startsWith(`${ROOM_PREFIX}/`)) {
    return { status: 404 }
  }
  if (pathname.includes('\\')) return { status: 404 }

  let suffix
  try {
    suffix = decodeURIComponent(pathname.slice(ROOM_PREFIX.length))
  } catch {
    return { status: 400 }
  }

  if (!suffix.startsWith('/') || suffix.includes('\\') || suffix.includes('//')) {
    return { status: 404 }
  }

  const segments = suffix.split('/').filter(Boolean)

  if (segments.some(segment => segment === '.' || segment === '..')) {
    return { status: 404 }
  }

  // Socket.IO polling: handshake and long-polling GET/POST requests.
  if (segments[0] === 'socket.io') {
    if (method !== 'GET' && method !== 'POST') return { status: 405 }
    return { endpoint: suffix }
  }

  if (segments[0] !== 'api') return { status: 404 }

  const route = segments.join('/')

  if (method === 'GET' && ROOM_GET_ROUTES.has(route)) return { endpoint: suffix }
  if (method === 'POST' && ROOM_POST_ROUTES.has(route)) return { endpoint: suffix }
  if (method === 'GET' && segments.length === 3 && segments[1] === 'rooms' && /^\d{1,10}$/.test(segments[2])) {
    return { endpoint: suffix }
  }

  return { status: segments.length > 0 && ROOM_GET_ROUTES.has(route) ? 405 : 404 }
}

function sendText (response, status, text) {
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  }).end(text)
}

function readBody (request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let overflow = false

    request.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        overflow = true
        chunks.length = 0
        return
      }
      if (!overflow) chunks.push(chunk)
    })
    // Drain the rest instead of destroying the request so the caller can still
    // answer with a useful 413.
    request.on('end', () => resolve(overflow ? { tooLarge: true } : { body: Buffer.concat(chunks) }))
    request.on('error', reject)
  })
}

function isSameOriginRequest (request) {
  const host = request.headers.host
  const origin = request.headers.origin

  if (origin && origin !== 'null') {
    try {
      if (new URL(origin).host !== host) return false
    } catch {
      return false
    }
  }

  // Defence in depth over the SameSite=Lax guest cookie: requests from another
  // site must not be able to drive the bridge even when a browser would send it.
  const site = request.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false

  return true
}

async function proxyRoomRequest (request, response, roomServer, pathname) {
  if (!roomServer) {
    sendText(response, 503, 'The guest room bridge is not configured. Start the server with --room-server <KaraokeEternal URL>.')
    return
  }

  if (!isSameOriginRequest(request)) {
    sendText(response, 403, 'Cross-origin room requests are not allowed.')
    return
  }

  const route = resolveRoomRoute(pathname, request.method)

  if (route.status) {
    sendText(response, route.status, route.status === 405 ? 'Method not allowed' : 'Not found')
    return
  }

  let body = null
  if (request.method !== 'GET') {
    if (Number(request.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
      sendText(response, 413, 'Request body is too large.')
      return
    }

    let read
    try {
      read = await readBody(request)
    } catch {
      sendText(response, 400, 'Could not read the request.')
      return
    }

    if (read.tooLarge) {
      sendText(response, 413, 'Request body is too large.')
      return
    }

    body = read.body
  }

  const base = new URL(roomServer)
  const search = new URL(request.url ?? '/', 'http://localhost').search
  const upstreamPath = `${base.pathname.replace(/\/$/, '')}${route.endpoint}`
  const upstreamTarget = `${upstreamPath}${search}`

  if (/[\r\n]/.test(upstreamTarget)) {
    sendText(response, 400, 'Invalid room request.')
    return
  }

  let target
  try {
    target = new URL(`${base.origin}${upstreamTarget}`)
  } catch {
    sendText(response, 400, 'Invalid room request.')
    return
  }

  const schemesList = ['http:', 'https:']
  const domainsList = [base.hostname]

  if (!schemesList.includes(target.protocol) || !domainsList.includes(target.hostname) || target.port !== base.port) {
    sendText(response, 400, 'Invalid room request.')
    return
  }

  const headers = { 'x-forwarded-for': request.socket.remoteAddress ?? '' }

  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers[name]
    if (value !== undefined) headers[name] = value
  }

  if (body) headers['content-length'] = String(body.length)

  const requestImpl = target.protocol === 'https:' ? httpsRequest : httpRequest

  const upstream = requestImpl(target, { method: request.method, headers }, (upstreamResponse) => {
    const responseHeaders = {}

    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = upstreamResponse.headers[name]
      if (value !== undefined) responseHeaders[name] = value
    }

    responseHeaders['cache-control'] = 'no-store'
    response.writeHead(upstreamResponse.statusCode ?? 502, responseHeaders)
    upstreamResponse.pipe(response)
  })

  upstream.on('error', () => {
    if (response.headersSent) {
      response.destroy()
      return
    }
    sendText(response, 502, 'The karaoke room server is unreachable.')
  })

  // A long-polling guest can navigate away while the room server still holds
  // the request; release the upstream connection with it.
  response.on('close', () => {
    if (!response.writableFinished) upstream.destroy()
  })

  upstream.end(body ?? undefined)
}

async function handleRequest (request, response, roomServer) {
  let pathname
  try {
    pathname = new URL(request.url ?? '/', 'http://localhost').pathname
  } catch {
    sendText(response, 400, 'Bad request')
    return
  }

  if (pathname === ROOM_PREFIX || pathname.startsWith(`${ROOM_PREFIX}/`)) {
    await proxyRoomRequest(request, response, roomServer, pathname)
    return
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' }).end('Method not allowed')
    return
  }

  const resolved = resolvePath(request.url ?? '/')

  if (resolved.status !== 200) {
    response.writeHead(resolved.status).end(resolved.status === 400 ? 'Bad request' : 'Forbidden')
    return
  }

  let info
  try {
    info = await stat(resolved.path)
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found')
    return
  }

  if (!info.isFile()) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found')
    return
  }

  response.writeHead(200, {
    'content-type': MIME_TYPES[extname(resolved.path).toLowerCase()] ?? 'application/octet-stream',
    'content-length': info.size,
    // Local files change while editing; always revalidate.
    'cache-control': 'no-cache',
  })

  if (request.method === 'HEAD') {
    response.end()
    return
  }

  createReadStream(resolved.path).pipe(response)
}

/** Request handler, exported so the server can be exercised by tests. */
export function createHandler ({ roomServer = null } = {}) {
  return (request, response) => {
    handleRequest(request, response, roomServer).catch((error) => {
      console.error(error)
      if (!response.headersSent) response.writeHead(500)
      response.end('Internal error')
    })
  }
}

/**
 * The guest bridge uses HTTP long-polling only, so a WebSocket upgrade is a
 * request we do not support. Answer it explicitly instead of leaving the socket
 * to hang.
 */
export function attachUpgradeRejection (server) {
  server.on('upgrade', (request, socket) => {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
  })
  return server
}

const isMain = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  const argv = process.argv.slice(2)
  const port = parsePort(argv)
  const host = parseHost(argv)
  const roomServer = parseRoomServer(argv)
  const loopback = host === 'localhost' || host === '::1' || host.startsWith('127.')
  const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host

  const server = attachUpgradeRejection(createServer(createHandler({ roomServer })))

  server.listen(port, host, () => {
    console.log(`Karaoke player running at http://${displayHost}:${port}`)
    if (roomServer) {
      console.log(`Guest room join at http://${displayHost}:${port}/guest/ (bridged to ${roomServer})`)
    } else {
      console.log('Guest room join is disabled; pass --room-server <KaraokeEternal URL> to enable it.')
    }
    if (!loopback) {
      console.log(`Listening on ${host}; other devices on your network can reach this player.`)
      if (roomServer) console.log('The guest room bridge is reachable from other devices too.')
    }
    console.log('Press Ctrl+C to stop.')
  })
}
