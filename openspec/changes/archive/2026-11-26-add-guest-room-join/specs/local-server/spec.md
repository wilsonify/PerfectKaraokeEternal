# Spec Delta

## REMOVED Requirements

### Requirement: Read-only HTTP methods

**Reason**: the guest bridge must accept `POST` on the room endpoints that create a guest session,
and the blanket read-only rule would forbid it.

**Migration**: replaced by "HTTP methods per route", which keeps application files read-only.

## ADDED Requirements

### Requirement: HTTP methods per route

The server SHALL answer `GET` and `HEAD` for the application's own files and SHALL answer `405` to
any other method for them. When a room server is configured, the guest bridge SHALL also accept
`POST` for the room endpoints that require it, and SHALL answer `404` for paths outside its
allowlist or `405` for an allowlisted path reached with the wrong method.

#### Scenario: Unsupported method on application files

- **GIVEN** the server is running
- **WHEN** a client sends `POST`, `PUT` or `DELETE` to `/`, `/js/app.js` or a file under `/assets/`
- **THEN** the response is `405`

#### Scenario: Guest sign-in through the bridge

- **GIVEN** the server is started with `--room-server`
- **WHEN** a client posts to `/room/api/user`
- **THEN** the request is forwarded to the room server

#### Scenario: Wrong method on a bridged route

- **GIVEN** the server is started with `--room-server`
- **WHEN** a client sends `DELETE` to `/room/api/rooms/1`
- **THEN** the response is `404` or `405`
- **AND** nothing is forwarded

### Requirement: Guest page

The server SHALL serve the guest page at `/guest`, `/guest/` and `/guest.html`, using the same
document for all three so invitation query parameters are read by the page. The guest page SHALL
require the same application-file allowlist as the rest of the app, and any other path below
`/guest/` SHALL be answered as not found.

#### Scenario: Guest page is served

- **GIVEN** the server is running
- **WHEN** a client requests `/guest/?roomId=1`
- **THEN** the guest document is returned with `200`
- **AND** its styles, scripts and images load from the application allowlist

#### Scenario: Unknown guest path

- **GIVEN** the server is running
- **WHEN** a client requests `/guest/anything-else`
- **THEN** the response is `404`

### Requirement: Fixed room server bridge

The server SHALL forward room requests only to the single room server the operator configured with
`--room-server` or `ROOM_SERVER`. The value SHALL be an `http` or `https` URL without credentials,
query or fragment; anything else SHALL stop the server from starting. The browser SHALL NOT be able
to choose or influence the upstream host or port. Without a configured room server the bridge SHALL
answer `503` and the rest of the player SHALL keep working.

#### Scenario: No room server configured

- **GIVEN** the server is started without `--room-server`
- **WHEN** a client requests `/room/api/rooms/1`
- **THEN** the response is `503`
- **AND** the player itself is unaffected

#### Scenario: Invalid room server value

- **GIVEN** `--room-server` names a non-HTTP URL, or a URL with credentials, a query or a fragment
- **WHEN** the server starts
- **THEN** it refuses to start and reports the invalid value

#### Scenario: Client cannot redirect the bridge

- **GIVEN** a request to `/room/api/rooms/1`
- **WHEN** it carries any header or parameter naming another host
- **THEN** the request still goes only to the configured room server

### Requirement: Bridge allowlist

The bridge SHALL accept only these room endpoints: `GET api/rooms`, `GET api/rooms/<digits>`,
`GET api/user`, `POST api/user`, `POST api/logout`, and `socket.io` polling requests with `GET` or
`POST`. Every other path SHALL be answered `404` without being forwarded, so administrative,
preference, provider, media and playback endpoints are unreachable through this app. Dot segments,
backslashes, doubled slashes and malformed percent-encoding SHALL be rejected.

#### Scenario: Reading the invited room

- **GIVEN** a running bridge
- **WHEN** a client requests `/room/api/rooms/12`
- **THEN** the room is fetched from the room server
- **AND** the response body is returned unchanged

#### Scenario: Administrative endpoint blocked

- **GIVEN** a running bridge
- **WHEN** a client requests `/room/api/users`, `/room/api/prefs`, `/room/api/rooms/1/../users` or `/room/api/scan`
- **THEN** the response is `404`
- **AND** nothing is forwarded

#### Scenario: Traversal and malformed paths

- **GIVEN** a running bridge
- **WHEN** a client requests a path with `..`, a backslash or invalid percent-encoding
- **THEN** the request is rejected (`400` or `404`)
- **AND** no upstream request is made

### Requirement: Bridge request handling

The bridge SHALL forward the request's cookies and needed headers, drop hop-by-hop and client
`x-forwarded-*` headers, set `x-forwarded-for` to the connecting address, and cap request bodies at
128 KiB (`413` above it). It SHALL refuse requests whose `Origin` host differs from its own or whose
`Sec-Fetch-Site` says another site, and SHALL reject WebSocket upgrades with `400`.

#### Scenario: Guest cookie is forwarded

- **GIVEN** a browser holding the room's guest cookie on this origin
- **WHEN** it calls an allowlisted room endpoint
- **THEN** the cookie reaches the room server
- **AND** the room's `set-cookie` is returned to the browser

#### Scenario: Cross-site request

- **GIVEN** a request whose `Origin` is another site, or whose `Sec-Fetch-Site` is `cross-site`
- **WHEN** it targets a bridged route
- **THEN** the response is `403`
- **AND** nothing is forwarded

#### Scenario: WebSocket upgrade

- **GIVEN** a running bridge
- **WHEN** a client asks to upgrade `/room/socket.io/` to WebSocket
- **THEN** the request is rejected with `400`

#### Scenario: Oversized body

- **GIVEN** a running bridge
- **WHEN** a `POST` body exceeds 128 KiB
- **THEN** the response is `413`
- **AND** nothing is forwarded

### Requirement: Bridge responses and failures

The bridge SHALL return only `content-type`, `set-cookie`, `x-session-expired` and `retry-after`
from the room server, always with `cache-control: no-store`, SHALL NOT log cookies or bodies, and
SHALL answer `502` when the room server cannot be reached.

#### Scenario: Unneeded headers are dropped

- **GIVEN** a room server response carrying other headers
- **WHEN** the bridge passes it on
- **THEN** only the allowlisted headers reach the browser
- **AND** `cache-control: no-store` is present

#### Scenario: Room server unreachable

- **GIVEN** a configured room server that is not running
- **WHEN** an allowlisted endpoint is requested
- **THEN** the response is `502`
- **AND** the guest page reports that the room cannot be reached
