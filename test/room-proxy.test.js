import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { after, before, test } from 'node:test'
import { createHandler, parseRoomServer, resolveRoomRoute } from '../serve.js'

function listen (server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

function rawRequest (port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

let upstream
let upstreamPort
let upstreamRequests
let bridge
let bridgePort
let plain
let plainPort
let broken
let brokenPort

before(async () => {
  upstreamRequests = []
  upstream = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      upstreamRequests.push({
        url: req.url,
        method: req.method,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      })

      if (req.url?.startsWith('/api/rooms/1')) {
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': ['keToken=guest-token; Path=/; HttpOnly; SameSite=Lax'],
          'x-session-expired': '1',
          'server': 'karaoke-eternal',
        })
        res.end(JSON.stringify({ result: [1], entities: { 1: { roomId: 1, name: 'Room One' } } }))
        return
      }

      if (req.url === '/api/user' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': ['keToken=created; Path=/'] })
        res.end(JSON.stringify({ userId: 8, roomId: 1, name: 'Ada' }))
        return
      }

      if (req.url === '/api/user') {
        res.writeHead(401, { 'content-type': 'text/plain' })
        res.end('Unauthorized')
        return
      }

      if (req.url === '/api/logout') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }

      if (req.url?.startsWith('/socket.io/')) {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('0{"sid":"fake"}')
        return
      }

      res.writeHead(404)
      res.end()
    })
  })
  upstreamPort = await listen(upstream)

  bridge = createServer(createHandler({ roomServer: `http://127.0.0.1:${upstreamPort}/` }))
  bridgePort = await listen(bridge)

  plain = createServer(createHandler())
  plainPort = await listen(plain)

  broken = createServer(createHandler({ roomServer: 'http://127.0.0.1:9/' }))
  brokenPort = await listen(broken)
})

after(() => {
  for (const server of [upstream, bridge, plain, broken]) server?.close()
})

test('parseRoomServer requires a plain http(s) server URL', () => {
  assert.equal(parseRoomServer([], {}), null)
  assert.equal(parseRoomServer(['--room-server', 'http://kes:8080'], {}), 'http://kes:8080/')
  assert.equal(parseRoomServer([], { ROOM_SERVER: 'https://kes.example/ke' }), 'https://kes.example/ke/')
  assert.equal(parseRoomServer(['--room-server', 'http://one:1'], { ROOM_SERVER: 'http://two:2' }), 'http://one:1/')

  for (const value of ['ftp://kes', 'http://user:pass@kes', 'http://kes/?x=1', 'http://kes/#x', 'not a url', '--port']) {
    assert.throws(() => parseRoomServer(['--room-server', value], {}), /Invalid room server/, value)
  }

  assert.throws(() => parseRoomServer(['--room-server'], {}), /Invalid room server/)
})

test('resolveRoomRoute only allows the guest endpoints', () => {
  assert.equal(resolveRoomRoute('/room/api/rooms', 'GET').endpoint, '/api/rooms')
  assert.equal(resolveRoomRoute('/room/api/rooms/12', 'GET').endpoint, '/api/rooms/12')
  assert.equal(resolveRoomRoute('/room/api/user', 'GET').endpoint, '/api/user')
  assert.equal(resolveRoomRoute('/room/api/user', 'POST').endpoint, '/api/user')
  assert.equal(resolveRoomRoute('/room/api/logout', 'POST').endpoint, '/api/logout')
  assert.equal(resolveRoomRoute('/room/socket.io/', 'GET').endpoint, '/socket.io/')

  assert.equal(resolveRoomRoute('/room/api/prefs', 'GET').status, 404)
  assert.equal(resolveRoomRoute('/room/api/song/1', 'GET').status, 404)
  assert.equal(resolveRoomRoute('/room/api/users', 'GET').status, 404)
  assert.equal(resolveRoomRoute('/room/api/rooms/1', 'DELETE').status, 404)
  assert.equal(resolveRoomRoute('/room/api/rooms', 'POST').status, 405)
  assert.equal(resolveRoomRoute('/room/api/rooms/abc', 'GET').status, 404)
  assert.equal(resolveRoomRoute('/room/api/rooms/1/extra', 'GET').status, 404)
  assert.equal(resolveRoomRoute('/room/other', 'GET').status, 404)
  assert.equal(resolveRoomRoute('/room/api/%2e%2e/user', 'GET').status, 404)
})

test('the bridge explains that it is unconfigured', async () => {
  const response = await rawRequest(plainPort, '/room/api/rooms/1')

  assert.equal(response.status, 503)
  assert.match(response.body, /--room-server/)
})

test('an allowlisted GET is proxied with cookies and room headers', async () => {
  upstreamRequests.length = 0
  const response = await rawRequest(bridgePort, '/room/api/rooms/1?from=qr', {
    headers: { cookie: 'keToken=abc', accept: 'application/json' },
  })

  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(response.body).result, [1])
  assert.equal(response.headers['content-type'], 'application/json')
  assert.deepEqual(response.headers['set-cookie'], ['keToken=guest-token; Path=/; HttpOnly; SameSite=Lax'])
  assert.equal(response.headers['x-session-expired'], '1')
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.equal(response.headers.server, undefined)

  const proxied = upstreamRequests.at(-1)
  assert.equal(proxied.url, '/api/rooms/1?from=qr')
  assert.equal(proxied.method, 'GET')
  assert.equal(proxied.headers.cookie, 'keToken=abc')
  assert.match(proxied.headers['x-forwarded-for'], /127\.0\.0\.1|::1/)
})

test('a guest sign-up body and content type reach the room server unchanged', async () => {
  upstreamRequests.length = 0
  const boundary = '----perfect-karaoke-test'
  const body = [
    `--${boundary}`,
    'Content-Disposition: form-data; name="name"',
    '',
    'Ada',
    `--${boundary}`,
    'Content-Disposition: form-data; name="role"',
    '',
    'guest',
    `--${boundary}--`,
    '',
  ].join('\r\n')

  const response = await rawRequest(bridgePort, '/room/api/user', {
    method: 'POST',
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': Buffer.byteLength(body),
      'cookie': 'keToken=abc',
    },
    body,
  })

  assert.equal(response.status, 200)
  assert.deepEqual(response.headers['set-cookie'], ['keToken=created; Path=/'])

  const proxied = upstreamRequests.at(-1)
  assert.equal(proxied.url, '/api/user')
  assert.equal(proxied.method, 'POST')
  assert.equal(proxied.headers['content-type'], `multipart/form-data; boundary=${boundary}`)
  assert.match(proxied.body, /name="role"[\s\S]*guest/)
})

test('room-only endpoints are not reachable through the bridge', async () => {
  for (const [path, method] of [
    ['/room/api/prefs', 'GET'],
    ['/room/api/users', 'GET'],
    ['/room/api/song/1', 'GET'],
    ['/room/api/rooms', 'POST'],
    ['/room/api/rooms/1', 'DELETE'],
  ]) {
    const response = await rawRequest(bridgePort, path, { method })
    assert.ok([404, 405].includes(response.status), `${method} ${path} -> ${response.status}`)
  }
})

test('path traversal cannot escape the guest endpoints', async () => {
  for (const path of [
    '/room/api/../prefs',
    '/room/api/%2e%2e/prefs',
    '/room/api/rooms/1/%2e%2e/%2e%2e/prefs',
    '/room/api/..%5cprefs',
    '/room//api/user',
  ]) {
    const response = await rawRequest(bridgePort, path)
    assert.ok([400, 404].includes(response.status), `${path} -> ${response.status}`)
  }
})

test('cross-origin requests are refused before reaching the room server', async () => {
  upstreamRequests.length = 0

  const foreignOrigin = await rawRequest(bridgePort, '/room/api/user', {
    method: 'POST',
    headers: { 'origin': 'http://evil.example', 'content-type': 'text/plain', 'content-length': '0' },
  })
  assert.equal(foreignOrigin.status, 403)
  assert.equal(upstreamRequests.length, 0)

  const crossSite = await rawRequest(bridgePort, '/room/api/rooms/1', {
    headers: { 'sec-fetch-site': 'cross-site' },
  })
  assert.equal(crossSite.status, 403)

  const sameSiteOtherPort = await rawRequest(bridgePort, '/room/api/rooms/1', {
    headers: { 'sec-fetch-site': 'same-site' },
  })
  assert.equal(sameSiteOtherPort.status, 403)

  const ownOrigin = await rawRequest(bridgePort, '/room/api/rooms/1', {
    headers: { 'origin': `http://127.0.0.1:${bridgePort}`, 'sec-fetch-site': 'same-origin' },
  })
  assert.equal(ownOrigin.status, 200)
})

test('an oversized sign-up body is refused', async () => {
  const response = await new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1',
      port: bridgePort,
      path: '/room/api/user',
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
    }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.write('x'.repeat(140 * 1024))
    req.end()
  })

  assert.equal(response.status, 413)
})

test('an unreachable room server maps to 502', async () => {
  const response = await rawRequest(brokenPort, '/room/api/rooms/1')
  assert.equal(response.status, 502)
})

test('the guest page and its modules are served', async () => {
  for (const [path, type] of [
    ['/guest', /text\/html/],
    ['/guest/', /text\/html/],
    ['/guest.html', /text\/html/],
    ['/css/guest.css', /text\/css/],
    ['/js/guest/session.js', /text\/javascript/],
    ['/js/vendor/socket.io.min.js', /text\/javascript/],
  ]) {
    const response = await rawRequest(plainPort, path)
    assert.equal(response.status, 200, path)
    assert.match(response.headers['content-type'], type, path)
  }

  const guest = await rawRequest(plainPort, '/guest/?roomId=1')
  assert.equal(guest.status, 200)
  assert.match(guest.body, /js\/vendor\/socket\.io\.min\.js/)
  assert.match(guest.body, /js\/guest\/guest\.js/)
})
