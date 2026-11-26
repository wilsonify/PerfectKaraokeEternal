# guest-join Specification

## Purpose

Define how a phone joins a KaraokeEternal room from its QR invitation and adds songs to that
room's real queue: reading the invitation, signing in through the room's own protocol, showing the
room's catalog and queue, and reporting the outcome of each submission. The room server remains the
only owner of the room, guest account, catalog and queue.

## Requirements

### Requirement: Invitation parsing

The guest page SHALL read a room invitation from its own URL: `roomId` is required and SHALL be a
positive integer that fits a room id, and `password` is optional and SHALL be base64 that decodes to
a room password. Malformed values SHALL NOT raise an error: a bad `roomId` SHALL show an invitation
error instead of contacting the room, and an unreadable `password` SHALL be ignored and reported so
the guest can type the password.

#### Scenario: Invitation with a room only

- **GIVEN** the URL `/guest/?roomId=1`
- **WHEN** the guest page loads
- **THEN** it looks up room 1 and offers the name form

#### Scenario: Invitation with a password

- **GIVEN** the URL `/guest/?roomId=1&password=c2VjcmV0`
- **WHEN** the guest page loads
- **THEN** it treats `secret` as the room password
- **AND** it does not ask the guest to type it

#### Scenario: Missing or malformed room id

- **GIVEN** a URL without `roomId`, with `roomId=abc`, `roomId=0` or an out-of-range value
- **WHEN** the guest page loads
- **THEN** it shows an invitation error
- **AND** no room request is made

#### Scenario: Unreadable password

- **GIVEN** an invitation whose `password` is not valid base64
- **WHEN** the guest page loads
- **THEN** it ignores the password
- **AND** explains that the password must be typed if the room needs one

### Requirement: Room lookup before joining

Before offering a name form the guest page SHALL request the room from the room server. A room that
does not exist or is closed SHALL be reported as unavailable, and the room's name, id and password
requirement SHALL be displayed.

#### Scenario: Open room

- **GIVEN** room 1 is open and allows guests
- **WHEN** the guest page loads
- **THEN** the room's name and id are shown
- **AND** the name form is offered

#### Scenario: Closed or missing room

- **GIVEN** the invitation names a closed or deleted room
- **WHEN** the guest page loads
- **THEN** the page reports that the room is not available
- **AND** no guest sign-in is attempted

### Requirement: Guest sign-in through the room protocol

Joining SHALL use the room server's own guest sign-in: a 2–50 character display name, `role=guest`,
the invitation's room id, and the room password when one is required. The guest page SHALL reuse an
existing guest session when it belongs to the same room, and SHALL NOT create a second guest for a
refresh. A session for another room or an expired session SHALL be ended before joining, and an
expired session SHALL return the guest to the name form with an explanation.

#### Scenario: First join

- **GIVEN** no guest session
- **WHEN** the guest submits a valid name
- **THEN** the room server creates the guest
- **AND** the guest page connects to the room

#### Scenario: Short name

- **GIVEN** a name shorter than two characters
- **WHEN** the guest submits the form
- **THEN** the page asks for a longer name
- **AND** no sign-in request is made

#### Scenario: Password-protected room

- **GIVEN** room 1 requires a password
- **WHEN** the invitation carries the password or the guest types it
- **THEN** the sign-in succeeds
- **AND** the page does not ask for the password again

#### Scenario: Wrong or missing password

- **GIVEN** a room that requires a password
- **WHEN** the sign-in is submitted without it or with a wrong one
- **THEN** the room server's message is shown
- **AND** the guest stays on the name form

#### Scenario: Refresh keeps the guest

- **GIVEN** a joined guest with the room open
- **WHEN** the page is reloaded
- **THEN** the same guest session is reused
- **AND** the room queue is shown without joining again

#### Scenario: Expired session

- **GIVEN** a guest session the room server has expired
- **WHEN** the guest page loads or submits a song
- **THEN** the page reports the expiry
- **AND** offers to rejoin the room

#### Scenario: Another room's session

- **GIVEN** a guest session for room 1
- **WHEN** the invitation is for room 2
- **THEN** the old session is ended before the new sign-in
- **AND** the guest never posts to room 1 from room 2

### Requirement: Room catalog and search

The song catalog SHALL come from the room server's library push and SHALL be searchable by artist
and title. Only songs present in the room's catalog MAY be submitted, so the page never invents a
song id. The page SHALL report an empty catalog distinctly from an empty search result.

#### Scenario: Catalog received

- **GIVEN** a joined guest
- **WHEN** the room pushes its library
- **THEN** the page lists the room's songs with artist and duration
- **AND** reports how many songs the room has

#### Scenario: Search

- **GIVEN** a room catalog containing “Hey Jude” by The Beatles
- **WHEN** the guest types `hey`
- **THEN** only matching songs are listed
- **AND** the count of matches is shown

#### Scenario: No match

- **GIVEN** a room catalog
- **WHEN** the search matches nothing
- **THEN** the page says no songs match
- **AND** the catalog is not reported as empty

### Requirement: Queue submission and acknowledgement

Adding a song SHALL send `server/QUEUE_ADD` with the catalog's song id and SHALL show success only
after the room acknowledges it with `server/QUEUE_ADD_SUCCESS`. A rejection SHALL show the room's
own message, and a missing acknowledgement SHALL be reported after a bounded wait. A song already
waiting for its acknowledgement SHALL NOT be submitted again, while the add controls remain usable
for other songs.

#### Scenario: Accepted submission

- **GIVEN** a joined guest with the room open
- **WHEN** the guest adds a song
- **THEN** the button shows a pending state
- **AND** success is shown only after the acknowledgement
- **AND** the room's queue push shows the entry

#### Scenario: Rejected submission

- **GIVEN** a joined guest whose room has closed
- **WHEN** the guest adds a song
- **THEN** the room's error message is shown
- **AND** no success is claimed

#### Scenario: Missing acknowledgement

- **GIVEN** a joined guest
- **WHEN** the room does not acknowledge within the timeout
- **THEN** the page reports that the song was not confirmed
- **AND** the song can be tried again

#### Scenario: Duplicate while pending

- **GIVEN** a song waiting for its acknowledgement
- **WHEN** the guest adds the same song again
- **THEN** no second submission is sent
- **AND** the pending state is unchanged

### Requirement: Connection state and recovery

The guest page SHALL show whether it is connecting, connected, reconnecting or failed. A dropped
connection SHALL reconnect without losing the room, and the queue and catalog SHALL be reloaded from
the room's pushes after reconnecting.

#### Scenario: Connection lost and restored

- **GIVEN** a connected guest
- **WHEN** the socket drops and reconnects
- **THEN** the page shows the reconnecting state
- **AND** returns to connected with the room's current queue and catalog

#### Scenario: Room unreachable

- **GIVEN** the room server cannot be reached
- **WHEN** the guest page loads or reconnects
- **THEN** the page explains the failure and offers a retry
- **AND** does not claim the guest is in the room

### Requirement: The room server owns the queue

The guest page SHALL NOT keep a queue of its own: what it displays SHALL be the room's queue push,
and the only way it changes the queue SHALL be a submission the room acknowledges.

#### Scenario: Queue shown from the room

- **GIVEN** a joined guest
- **WHEN** another singer adds a song in the room
- **THEN** the guest page shows that entry
- **AND** it survives reloading the page

#### Scenario: No local queue after failure

- **GIVEN** a submission the room rejected
- **WHEN** the page renders the queue
- **THEN** the rejected song is not listed
