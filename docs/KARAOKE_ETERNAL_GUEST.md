# KaraokeEternal guest joining

A host who runs a [KaraokeEternal](https://github.com/bhj/KaraokeEternal) room can print or show the
room's QR code, and singers can scan it with a phone and add songs to that room's real queue. The
phone gets a small, phone-first page from PerfectKaraokeEternal; the room, the guest account, the
song catalog and the queue all stay on the KaraokeEternal server.

This page is for a host or developer setting that up. Nothing here is required to use
PerfectKaraokeEternal on its own.

## Why a bridge is needed

KaraokeEternal authenticates a guest with an httpOnly `keToken` cookie and sends no CORS headers. A
phone page served from PerfectKaraokeEternal's origin cannot read or send that cookie, so it cannot
talk to the room server directly — and KaraokeEternal is not modified here. Instead, `serve.js` can
act as a same-origin bridge to **one** fixed room server:

```bash
node serve.js --room-server http://192.168.1.50:8080
# or: ROOM_SERVER=http://192.168.1.50:8080 node serve.js
```

The phone then talks to `/room/...` on PerfectKaraokeEternal's origin, and the bridge forwards only
the endpoints the guest protocol needs. Without `--room-server`, nothing changes: the player works
as before, and `/guest/` explains that guest joining is not configured.

## Setup

1. Run KaraokeEternal and create the room. In the room's preferences, allow the **guest** role to
   create new accounts; the default is off, and a QR code alone does not grant permission.
2. Start PerfectKaraokeEternal with the room server:

   ```bash
   node serve.js --host 0.0.0.0 --room-server http://<karaoke-eternal-host>:8080
   ```

   `--host 0.0.0.0` is needed for phones to reach this server on the LAN.
3. In KaraokeEternal's room preferences, set the QR code's **URL** to:

   ```text
   http://<perfect-karaoke-host>:3000/guest/
   ```

   KaraokeEternal appends `?roomId=<id>` (and `&password=<base64 room password>` when the room has
   a password), so the printed QR now points at the guest page.
4. Scan the QR with a phone, or open the URL directly. The phone must be able to reach both servers.

Guest sessions live on PerfectKaraokeEternal's origin (the bridge forwards the room server's
cookie), so a guest is remembered for the room server's 48-hour session lifetime. A room password
protects the room; it is separate from the guest-role permission in step 1.

## What the guest page does

- Reads `roomId` and the optional base64 `password` from the invitation. Missing or invalid values
  show an error instead of guessing.
- Looks the room up, shows its name, and offers a name form (2–50 characters).
- Reuses an existing guest session for the same room; a session for another room is ended first, and
  an expired one returns the guest to the name form.
- Loads the room's catalog from the server's `library/PUSH` and searches artist and title locally.
- Adds a song with `server/QUEUE_ADD` and shows success only for `server/QUEUE_ADD_SUCCESS`; the
  room's error message is shown verbatim when it rejects the song.
- Shows the room's queue from `queue/PUSH` — it never keeps a queue of its own.
- Reports connecting, connected, reconnecting and failure states; after a reconnect it reloads the
  room's state from the server's pushes.

## Protocol used (KaraokeEternal 2.x)

The implementation follows KaraokeEternal's source; no server change is involved.

| Purpose | Request |
| --- | --- |
| Room lookup | `GET api/rooms/<roomId>` (open rooms only) |
| Current session | `GET api/user` |
| Guest sign-in | `POST api/user` (multipart: `name`, `roomId`, `role=guest`, optional `roomPassword`) |
| Sign out | `POST api/logout` |
| Socket | Socket.IO 4 at `socket.io`, polling transport, cookie-authenticated |
| Catalog | `library/PUSH` |
| Queue | `queue/PUSH` |
| Add a song | emit `server/QUEUE_ADD` `{ songId }`, ack `server/QUEUE_ADD_SUCCESS` / `server/QUEUE_ADD_ERROR` |

The QR itself is built by KaraokeEternal: the base is the room's QR URL preference (or the player
URL without `/player`), plus `roomId`, plus `password=btoa(room password)` when the room has one.

## Bridge boundary

Only these routes are forwarded, and only to the configured room server:

| Method | Path |
| --- | --- |
| GET | `api/rooms` |
| GET | `api/rooms/<digits>` |
| GET | `api/user` |
| POST | `api/user` |
| POST | `api/logout` |
| GET/POST | `socket.io/*` (polling) |

Everything else answers `404` — including admin, prefs, users, providers, media and scan endpoints.
The bridge also:

- refuses requests whose `Origin` host differs from its own, or whose `Sec-Fetch-Site` is another
  site (`403`);
- rejects WebSocket upgrades with `400`, so only polling is used;
- caps request bodies at 128 KiB (`413`);
- drops hop-by-hop and client `x-forwarded-*` headers, sets `x-forwarded-for`, forwards cookies, and
  returns only `content-type`, `set-cookie`, `x-session-expired` and `retry-after` with
  `cache-control: no-store`;
- never logs cookies or bodies;
- answers `503` when no room server is configured and `502` when it cannot be reached.

A URL with credentials, a query or a fragment is refused at startup, and the browser cannot choose
the upstream.

## Limitations

- **One room server per PerfectKaraokeEternal process.** Multiple KaraokeEternal servers are not
  multiplexed.
- **Polling only.** The bridge intentionally does not proxy WebSocket upgrades; Socket.IO falls back
  to HTTP long-polling, which is slower but sufficient for adding songs.
- **HTTPS on the room server.** If KaraokeEternal uses `Secure` cookies (HTTPS), the guest page must
  also be served over HTTPS, otherwise the browser will not send the cookie.
- **Shared rate limits.** To KaraokeEternal every guest arrives from the bridge's address, so its
  per-IP limits (guest sign-ups and failed sign-ins) are shared by all guests.
- **48-hour sessions.** After the room server's session expires the guest page asks the singer to
  rejoin by name.
- **The room server does not validate a submitted song id.** The guest page only submits ids from
  the room's own catalog; the upstream gap is neither widened nor fixed here.
- **QR pixel decoding is not automated.** The QR URL format is source-verified and the QR value is
  checked in the browser, but decoding the printed pixels depends on the browser
  (`BarcodeDetector`), so scanning a physical code remains a manual check.

## Verification

```bash
npm test        # unit, proxy and real-server integration suites
npm run lint
npx openspec validate --all --strict
```

`test/guest-integration.test.js` starts a real KaraokeEternal from the sibling checkout, seeds a
temporary catalog, and runs the same guest script twice — directly against that server and through
this bridge — requiring identical room, guest, catalog, queue and acknowledgement results. It also
covers a queue entry observed by an admin socket, a closed room, a room that forbids guests, a
password-protected room, duplicate clicks while a submission is pending, reconnect, refresh reuse
and two rooms with no cross-room submission. When KaraokeEternal is not built the suite skips with
that reason rather than passing silently.

`test/guest-invite.test.js`, `guest-session.test.js`, `guest-catalog.test.js`,
`guest-vendor.test.js` and `room-proxy.test.js` cover the invitation parser, the guest state
machine, search, the vendored Socket.IO client's version and license, and the bridge's allowlist,
traversal, header, cookie, size, origin and failure cases.

The browser check that was performed: with KaraokeEternal running, the player's QR component value
was read for a room without a password (`http://127.0.0.1:3100/guest/?roomId=1`), the same room with
a QR password (`…&password=c2VjcmV0MTIz`) and a second room (`…?roomId=2`); the password invitation
was opened on a 390×844 viewport, joined, searched, added a song that appeared in the room queue, and
survived a reload on the same guest session. QR pixels were not decoded because this Chromium build
does not expose `BarcodeDetector`.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| “Guest joining is not configured” | Start the server with `--room-server <KaraokeEternal URL>`. |
| “The karaoke room server is unreachable” | The room server is down, or its address/port is wrong. |
| “New guest accounts are not allowed in this room” | Enable the guest role for that room in KaraokeEternal. |
| “Room password is required” | The room has a password; set the QR password in the room's QR preferences so the QR carries it, or type it. |
| The phone cannot open the page | Use `--host 0.0.0.0` and a LAN address the phone can reach. |
| Guest is asked to rejoin | The 48-hour session expired, or the room's cookie was cleared. |
