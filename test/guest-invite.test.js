import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseInvite, PASSWORD_MAX_LENGTH, ROOM_ID_MAX } from '../js/guest/invite.js'

test('parses the invitation KaraokeEternal encodes for a room', () => {
  assert.deepEqual(parseInvite('?roomId=12'), { ok: true, roomId: 12, password: null, passwordInvalid: false })
  assert.deepEqual(parseInvite('?roomId=1&password=c2VjcmV0'), {
    ok: true,
    roomId: 1,
    password: 'secret',
    passwordInvalid: false,
  })
})

test('parses full QR URLs, including a custom QR base and a server base path', () => {
  const cases = [
    ['http://192.168.1.10:8080/?roomId=1', 1, null],
    ['http://192.168.1.10:8080/?roomId=1&password=c2VjcmV0', 1, 'secret'],
    ['http://pk.local:3000/guest/?roomId=4', 4, null],
    ['https://karaoke.example/ke/?roomId=27&password=cGFzc3dvcmQ=', 27, 'password'],
  ]

  for (const [url, roomId, password] of cases) {
    const parsed = parseInvite(new URL(url).search)
    assert.equal(parsed.ok, true, url)
    assert.equal(parsed.roomId, roomId, url)
    assert.equal(parsed.password, password, url)
  }
})

test('keeps room ids apart when several rooms exist', () => {
  const first = parseInvite('?roomId=1')
  const second = parseInvite('?roomId=2')
  assert.notEqual(first.roomId, second.roomId)
})

test('rejects a missing or malformed room id', () => {
  for (const [search, code] of [
    ['', 'room-missing'],
    ['?password=c2VjcmV0', 'room-missing'],
    ['?roomId=', 'room-invalid'],
    ['?roomId=abc', 'room-invalid'],
    ['?roomId=0', 'room-invalid'],
    ['?roomId=-1', 'room-invalid'],
    ['?roomId=1.5', 'room-invalid'],
    ['?roomId=1e3', 'room-invalid'],
    ['?roomId=99999999999999999999', 'room-invalid'],
  ]) {
    const parsed = parseInvite(search)
    assert.equal(parsed.ok, false, search)
    assert.equal(parsed.code, code, search)
    assert.equal(typeof parsed.message, 'string')
  }
})

test('rejects a room id above the supported range', () => {
  const parsed = parseInvite(`?roomId=${ROOM_ID_MAX + 1}`)
  assert.equal(parsed.ok, false)
  assert.equal(parsed.code, 'room-invalid')
})

test('unreadable or oversized invitation passwords do not break the invite', () => {
  for (const password of ['%%%', 'a', 'x'.repeat(400)]) {
    const parsed = parseInvite(`?roomId=3&password=${encodeURIComponent(password)}`)
    assert.equal(parsed.ok, true, password)
    assert.equal(parsed.roomId, 3)
    assert.equal(parsed.password, null)
    assert.equal(parsed.passwordInvalid, true)
  }
})

test('caps a decoded password at the supported length', () => {
  // One byte over the limit still fits the encoded cap, so it is truncated
  // rather than rejected.
  const encoded = Buffer.from('x'.repeat(PASSWORD_MAX_LENGTH + 1), 'latin1').toString('base64')
  const parsed = parseInvite(`?roomId=5&password=${encodeURIComponent(encoded)}`)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.password.length, PASSWORD_MAX_LENGTH)
})

test('ignores unrelated invitation parameters', () => {
  const parsed = parseInvite('?redirect=//evil.example&roomId=8&url=https://evil.example')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.roomId, 8)
  assert.equal(parsed.password, null)
})

test('decodes the same Latin-1 password encoding the player uses', () => {
  const encoded = Buffer.from('pässwörd', 'latin1').toString('base64')
  const parsed = parseInvite(`?roomId=2&password=${encodeURIComponent(encoded)}`)
  assert.equal(parsed.password, 'pässwörd')
})
