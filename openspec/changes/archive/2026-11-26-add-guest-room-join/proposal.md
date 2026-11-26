# Proposal

## Why

Hosts who run a KaraokeEternal room want the printed QR code to work for singers who only have a
phone. KaraokeEternal's guest protocol is cookie-based and same-origin, so a phone cannot post a
guest sign-in to that server from this app's origin, and this project must not change
KaraokeEternal's source to add CORS. A phone therefore cannot join the room from the static player
today, even though the room server supports guests.

## What Changes

- Add a phone-first guest page at `/guest/` that reads a KaraokeEternal QR invitation
  (`?roomId=<id>[&password=<base64>]`), shows the room, joins as a guest, browses the room's real
  catalog, submits songs, and reports success only after the room acknowledges the submission.
- Add an optional, fixed room bridge to `serve.js`: when started with `--room-server <url>`, the
  server proxies a small allowlisted subset of that one KaraokeEternal server (`rooms`, guest
  `user`, `logout`, and Socket.IO polling) so the room's httpOnly session cookie stays on this
  origin. Without `--room-server` the bridge answers `503` and the guest page explains that guest
  joining is not configured; the rest of the app is unchanged.
- Vendor the official `socket.io-client` 4.8 standalone build (MIT, with `npm run vendor:socket`)
  instead of hand-writing the Socket.IO protocol; keep no runtime dependency and no build step.
- Document the protocol, setup, security boundary and limitations; cover invite parsing, the guest
  state machine, the catalog, the proxy boundary and the vendored client with `node:test`, and prove
  protocol fidelity against a real KaraokeEternal server in an integration suite.

Out of scope: changing KaraokeEternal, running a second room server, storing a second queue, guest
accounts on this app, WebSocket transport through the bridge, proxying admin/prefs/media/player
endpoints, and phone layouts for the main player.

## Capabilities

### New Capabilities

- `guest-join`: reading a room invitation, joining one KaraokeEternal room as a guest through the
  room's own HTTP and Socket.IO protocol, browsing its catalog, submitting queue additions, and
  reporting connection, expiry and error states.

### Modified Capabilities

- `local-server`: the server may also serve the guest page and, only when an operator configures a
  single room server, bridge an allowlisted subset of routes to it. The read-only-methods
  requirement becomes per-route: application files stay read-only, and the bridge admits only the
  methods the room protocol uses.

## Impact

- `serve.js`: `--room-server` parsing, `/guest` route, `/room/*` bridge with origin and method
  checks, body cap, header allowlists and upgrade rejection.
- New `guest.html`, `css/guest.css`, `js/guest/{invite,session,catalog,guest}.js`,
  `js/vendor/socket.io.min.js` (+ license), `scripts/vendor-socket.js`.
- `package.json`: `socket.io-client@4.8.4` as a development dependency (integration tests use the
  official Node build) and the `vendor:socket` script; no runtime dependency is added.
- New tests `test/guest-invite.test.js`, `guest-session.test.js`, `guest-catalog.test.js`,
  `guest-vendor.test.js`, `room-proxy.test.js` and `guest-integration.test.js`; `test/serve.test.js`
  gains guest-route cases.
- Documentation: new `docs/KARAOKE_ETERNAL_GUEST.md`, plus updates to `README.md`,
  `docs/README.md`, `docs/ADMIN_GUIDE.md`, `docs/DEVELOPER_GUIDE.md` and `docs/CHANGELOG.md`.
- KaraokeEternal itself is not modified. Its build output is only used by the integration suite and
  by manual verification.

## Verification

- `npm test` and `npm run lint`.
- Unit tests: exact invitation URLs (with and without a base64 password, custom base, two rooms),
  malformed and out-of-range invitations, guest sign-in reuse/expiry, catalog search, duplicate
  suppression, acknowledgement, error and timeout transitions, the vendored client's version and
  license, and the bridge's allowlist, traversal, header, cookie, `502`/`503`/`404` cases.
- Integration (`test/guest-integration.test.js`, skipped with a reason when KaraokeEternal is not
  built): one script run directly against a real KaraokeEternal server and through this bridge must
  produce identical room, guest, catalog and acknowledgement results; plus a queue entry observed by
  an admin socket, a closed-room rejection, a guests-disabled rejection, a password-protected room,
  duplicate-pending suppression, reconnect, refresh reuse, and two rooms with no cross-room
  submission.
- Browser check (Chromium, 390×844): the KaraokeEternal player's QR component value equals
  `http://<host>/guest/?roomId=…` and gains `&password=<base64>` when the room has a QR password;
  the QR URL joins, searches, adds and shows the room queue; a reload keeps the session. QR pixel
  decoding is recorded as a gap when the browser has no `BarcodeDetector`.
