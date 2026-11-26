/*
 * KaraokeEternal room invitations.
 *
 * KaraokeEternal shows a QR code that links to `<base>?roomId=<id>`, adding
 * `&password=<base64>` when the room password is embedded. This module turns
 * that query string into a room id and an optional password, treating every
 * value as untrusted input: the id must be a small positive integer and the
 * password must decode as base64 within a bounded length.
 */

export const ROOM_ID_MAX = 2147483647
export const PASSWORD_MAX_LENGTH = 128

const ROOM_ID_PATTERN = /^\d{1,10}$/
// base64 for PASSWORD_MAX_LENGTH bytes, plus padding.
const PASSWORD_ENCODED_MAX_LENGTH = Math.ceil(PASSWORD_MAX_LENGTH / 3) * 4

/**
 * Parse a QR invitation.
 *
 * Returns `{ ok: true, roomId, password, passwordInvalid }` where `password` is
 * null when the invitation carried none, or `{ ok: false, code, message }`.
 */
export function parseInvite (search) {
  let params
  try {
    params = new URLSearchParams(typeof search === 'string' ? search : '')
  } catch {
    return { ok: false, code: 'invitation-invalid', message: 'That invitation link is not readable.' }
  }

  const rawRoomId = params.get('roomId')

  if (rawRoomId === null) {
    return { ok: false, code: 'room-missing', message: 'This link has no room in it. Scan the room’s QR code again.' }
  }

  if (!ROOM_ID_PATTERN.test(rawRoomId)) {
    return { ok: false, code: 'room-invalid', message: 'That room number is not valid. Scan the room’s QR code again.' }
  }

  const roomId = Number(rawRoomId)

  if (!Number.isSafeInteger(roomId) || roomId < 1 || roomId > ROOM_ID_MAX) {
    return { ok: false, code: 'room-invalid', message: 'That room number is not valid. Scan the room’s QR code again.' }
  }

  const encodedPassword = params.get('password')

  if (encodedPassword === null) return { ok: true, roomId, password: null, passwordInvalid: false }

  if (encodedPassword.length > PASSWORD_ENCODED_MAX_LENGTH) {
    return { ok: true, roomId, password: null, passwordInvalid: true }
  }

  let password
  try {
    password = decodeBase64(encodedPassword).slice(0, PASSWORD_MAX_LENGTH)
  } catch {
    return { ok: true, roomId, password: null, passwordInvalid: true }
  }

  return { ok: true, roomId, password, passwordInvalid: false }
}

/**
 * KaraokeEternal encodes the room password with `btoa`, which only accepts
 * Latin-1. Decode the same way, without throwing on bad input.
 */
function decodeBase64 (value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')

  if (typeof globalThis.atob === 'function') return globalThis.atob(normalized)
  if (typeof globalThis.Buffer !== 'undefined') return globalThis.Buffer.from(normalized, 'base64').toString('latin1')

  throw new Error('No base64 decoder')
}
