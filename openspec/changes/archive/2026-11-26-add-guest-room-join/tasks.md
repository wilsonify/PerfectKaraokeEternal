# Tasks

## 1. Protocol and invitation

- [x] 1.1 Record KaraokeEternal's QR URL and guest protocol from its source: QR base (`prefs.qr.url` or the player URL without `/player`), `roomId`, optional base64 `password`, `GET api/rooms/:id`, guest `POST api/user`, cookie session, `library/PUSH`, `queue/PUSH`, `server/QUEUE_ADD` and its ack. Verify against `KaraokeEternal/src/routes/Player/components/PlayerQR/PlayerQR.tsx` and `server/User/router.ts`.
- [x] 1.2 Add `js/guest/invite.js` to parse `roomId` and `password` from an untrusted URL with integer, range and base64 limits. Verify with `node --test test/guest-invite.test.js`.

## 2. Guest session and catalog

- [x] 2.1 Add `js/guest/session.js` with the room API wrappers, cookie-session reuse for the same room, guest sign-in (including a room password), expiry handling, socket connection, catalog and queue pushes, pending submissions, acknowledgement, error and timeout states. Verify with `node --test test/guest-session.test.js`.
- [x] 2.2 Add `js/guest/catalog.js` to normalise `library/PUSH` into searchable songs and only allow ids that the room pushed. Verify with `node --test test/guest-catalog.test.js`.
- [x] 2.3 Vendor the official `socket.io-client@4.8.4` standalone build with its MIT license and an `npm run vendor:socket` copy step; assert the bundled version matches `package.json`. Verify with `node --test test/guest-vendor.test.js`.

## 3. Bridge

- [x] 3.1 Add `--room-server` parsing and the `/room` bridge to `serve.js`: fixed upstream, route and method allowlist, origin and `Sec-Fetch-Site` checks, path normalisation, 128 KiB body cap, header allowlists, `no-store`, `502`/`503`, and WebSocket upgrade rejection. Verify with `node --test test/room-proxy.test.js`.
- [x] 3.2 Serve `/guest`, `/guest/` and `/guest.html` from `guest.html`, and keep the rest of the static allowlist unchanged. Verify with `node --test test/serve.test.js`.

## 4. Guest page

- [x] 4.1 Add `guest.html`, `css/guest.css` and `js/guest/guest.js`: invite error states, room name and password notice, name form, connection status, search, add buttons with pending and success states, room queue, and rejoin after expiry. Verify by inspection plus the integration suite and the browser check in 6.2.
- [x] 4.2 Send the invitation password when the room requires it and keep a typed password when the invitation has none. Verify in the browser check (6.2) and `node --test test/guest-integration.test.js`.

## 5. Tests

- [x] 5.1 Add `test/guest-integration.test.js`: start a real KaraokeEternal, run the same guest script directly and through the bridge and compare results; cover a queue entry observed by an admin socket, closed-room rejection, guests-disabled rejection, a password-protected room, duplicate pending suppression, reconnect, refresh reuse and two rooms. Verify with `node --test test/guest-integration.test.js`.
- [x] 5.2 Run the full suites. Verify `npm test` (190 tests) and `npm run lint` pass, and that the integration suite skips with a reason when KaraokeEternal is not built.

## 6. Verification and documentation

- [x] 6.1 Run a real KaraokeEternal and this server with `--room-server`, then check the QR component's live value for room 1 (with and without a QR password) and room 2. Verify the values equal `/guest/?roomId=…` and `…&password=<base64>`.
- [x] 6.2 Open the QR URL on a 390×844 viewport, join, search, add, confirm the room queue and reload to check the session is reused. Verify by inspecting the rendered page; record that QR pixel decoding is unavailable in this browser (`BarcodeDetector` missing).
- [x] 6.3 Merge this change into `openspec/specs/guest-join/spec.md` and `openspec/specs/local-server/spec.md`, update `openspec/config.yaml`'s context, and write `docs/KARAOKE_ETERNAL_GUEST.md` plus the README, administrator, developer, documentation-index and changelog updates. Verify with `npx openspec validate --all --strict`.
