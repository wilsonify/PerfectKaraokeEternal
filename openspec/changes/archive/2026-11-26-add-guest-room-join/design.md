# Design

## Why a bridge instead of direct calls

KaraokeEternal authenticates guests with an httpOnly `keToken` cookie and sets no CORS headers.
A browser page served from this app's origin cannot read that cookie, cannot send it cross-origin,
and cannot use `credentials: 'include'` without the server's permission. The only alternatives are
changing KaraokeEternal (forbidden) or serving the guest page from the room server itself (then the
QR would not point here and the page would not exist). A same-origin bridge is the smallest
solution that keeps the room server authoritative.

## Why it is not a general gateway

`--room-server` is one operator-chosen, fixed `http(s)` URL with no credentials, query or hash. The
bridge forwards only:

| Method | Path |
| --- | --- |
| GET | `api/rooms` |
| GET | `api/rooms/<digits>` |
| GET | `api/user` |
| POST | `api/user` |
| POST | `api/logout` |
| GET/POST | `socket.io/*` (polling only) |

Everything else returns `404`, so admin, prefs, providers, media, scan and song-info endpoints are
unreachable through this app. WebSocket upgrades are rejected with `400`, so no long-lived tunnel
exists. Requests with a foreign `Origin` or cross-site `Sec-Fetch-Site` are refused, bodies are
capped at 128 KiB, hop-by-hop and `x-forwarded-*` headers are dropped, and only `content-type`,
`set-cookie`, `x-session-expired` and `retry-after` come back. Responses are `no-store`, and cookies
and bodies are never logged.

## Why the official Socket.IO client

The room's socket protocol includes an engine.io handshake, polling framing, an acknowledgement
callback and server pushes. Reimplementing that by hand would be an untested protocol copy. The
official `socket.io-client` 4.8 standalone build matches KaraokeEternal's `socket.io ^4.8.4`; it is
vendored as a static file so the app keeps its no-install, no-build runtime. Node integration tests
import the same version from `devDependencies`, and a test asserts the bundle's version and license
match the recorded version.

## Guest modules

- `js/guest/invite.js`: parses untrusted query parameters into `{roomId, password, passwordInvalid}`,
  rejecting non-integers, out-of-range ids and unusable base64 without throwing.
- `js/guest/session.js`: the HTTP wrappers (room lookup, session probe, guest sign-in, logout) and a
  state machine covering status, session reuse for the same room, expiry, catalog and queue pushes,
  pending submissions, acknowledgement, error and timeout handling.
- `js/guest/catalog.js`: normalises `library/PUSH` into songs and implements search over artist and
  title.
- `js/guest/guest.js`: DOM rendering and event wiring only.

## Verification strategy

Protocol fidelity is measured, not assumed: `test/guest-integration.test.js` runs the same guest
script against the real server directly and through the bridge and compares the observed room,
guest, catalog, queue and acknowledgement results. Where the browser is needed (QR value, the
password carried from the QR, the pending and success states), the check is performed once and the
unverifiable part — decoding QR pixels — is reported as a gap.
