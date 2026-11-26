## [Unreleased]

- Phones can now join a KaraokeEternal room from its QR code: a `/guest/` page reads the invitation (including a base64 room password), joins as a guest through the room's own protocol, searches the room's real catalog and adds songs to the room's real queue, showing success only for the server's acknowledgement. Enable it with `--room-server <KaraokeEternal URL>`; without that flag the player is unchanged and the page explains that guest joining is not configured
- The server now has an optional, narrowly scoped room bridge: only `rooms`, the guest `user` endpoints, `logout` and Socket.IO polling are forwarded to the one configured KaraokeEternal server, with same-origin checks, a 128 KiB body cap, header allowlists, `no-store`, `502`/`503` replies and WebSocket upgrades rejected. Admin, preference, media and scan endpoints stay unreachable
- The guest page uses the official vendored Socket.IO 4.8 client (MIT, refreshed with `npm run vendor:socket`) instead of a hand-written protocol, and a new integration suite runs the same guest script against a real KaraokeEternal directly and through the bridge, requiring identical results; it covers queue entries, a closed room, a room that forbids guests, a password-protected room, duplicate clicks while pending, reconnect, refresh reuse and two rooms
- Documentation: added the KaraokeEternal guest guide and updated the README, administrator, developer and documentation index pages
- A numbered song folder such as `01 - Eve 6 - Inside Out/` now supplies the artist for the files inside it when their own names and tags carry none, so renamed folders load; a numbered folder whose title does not match the file is ignored
- Rendered backing tracks now inherit their artist and title from the tagged source file beside them, so a folder of numbered variants (`01 - Song.mp3` with `01 - Song - Karaoke.mp3`) loads instead of reporting the karaoke copy as an unreadable filename
- Documentation: added user, administrator, developer, and troubleshooting guides; moved the dated QA, UX, and upstream-issue reports to `docs/archive/`; corrected the local-server spec's LAN warning wording to match the server's actual message
- Reopening the library is now remembered for both the native folder picker and the directory-input fallback: `Reopen “<folder>”` restores the handle where the browser allows it, explains when the browser asks for the folder again, and reports granted, denied or unavailable access without clearing the loaded library
- Folder scans now use paths relative to the selected folder, so opening the same folder through the picker or the directory input no longer duplicates songs or drops the saved queue; a folder that cannot be read leaves the current library intact
- Library browsing now has media-type filter chips (CD+G, LRC, MP4, ZIP), a single keyboard tab stop with `↑`/`↓`/`Home`/`End` navigation, `Enter` to queue and `Shift+Enter` to play now, plus clear selected/current/next states in the song list
- Every song and queue row now shows what it can play (audio format, CD+G, LRC, ELRC, ZIP, MP4), duplicate queue entries are counted, the first queued song is marked "Next", and queue duration is estimated from fast MP3 header reads
- Skipped-file notices now group problems by cause (missing lyrics, unreadable filename, damaged archive, unreadable folder or file) and explain how to fix each one
- Artist groups merge alternate spellings of the same name ("The Beatles" / "Beatles, The"), and song rows, queue rows and the current-song card show consistent media capabilities
- Improved the idle stage with the number of loaded songs and keyboard hints, and moved the toast away from the transport controls
- Added a "Move to front" queue action and clearer next/current queue markers; queue duration totals note how many entries still have an unknown duration
- Pressing **Next** after a song has already ended no longer appends it to the Played history a second time
- Increased song-row and action-button target sizes, improved muted-text contrast, and added visible focus rings to filter chips and list navigation
- Added regression tests for media capabilities, filters, diagnostics, duration summaries and MP3 duration estimation

- Added a Background visual selector: Classic keeps the existing dark spectrum, and Hot Pink, Spectrum, Waveform, Aurora, Pulse, Starfield, Minimal and Off are also available. Styles react to the playing audio, switch during playback without touching the playhead or lyrics, and are remembered between visits
- The stage visualizer now draws a dark, low-opacity blue spectrum instead of a bright magenta one, so lyrics stay legible over it
- Rewrote the app as a local, dependency-free karaoke player. The browser reads a music folder directly (File System Access API) and plays MP3+G, zipped MP3+G, audio with LRC/ELRC lyrics, and MP4 files; the queue, favourites and display settings are remembered locally
- Removed the React client, the Koa server, the webpack/babel/vitest toolchain and all runtime dependencies. `npm start` serves the static app with Node's standard library, and the tests now use `node:test`
- Search matches keywords spanning both artist and title (e.g. "beatles all together now"), grouped by artist with alphabet jump and favourites
- Fixed CD+G backgrounds painting over the visualizer after the first frame; the stage now shows through on every frame, as it did before the rewrite
- Zipped albums now use folder names as an artist fallback and report corrupt archives without aborting the scan
- "Play now" removes one matching entry from the upcoming queue so it cannot play twice; duplicate queue entries remain allowed, matching upstream, with a toast confirming each add
- Added synchronized LRC/ELRC lyrics: line highlighting, ELRC word timing, automatic scrolling and click-to-seek. LRC/ELRC companions are paired in folders and ZIPs, ELRC can supply its own line headers, and CD+G still takes precedence when both are present
- Multi-track MP4 selectors handle tracks without ids, and the Safari-only browser limitation is documented
- Added regression tests for LRC/ELRC parsing and pairing, CD+G keying, deflated and multi-song ZIPs, resilient scanning, audio tracks and the static server
- The static server now serves only `index.html`, `css/`, `js/` and `assets/`, so tests, docs, `.git` and `node_modules` are no longer reachable. It listens on loopback by default; `--host`/`HOST` is an explicit opt-in for LAN access
- Zipped libraries ignore macOS AppleDouble (`._*`) entries instead of listing them as unplayable songs, and the same files are skipped during folder scans and drag-and-drop. Filenames that parse to an empty artist or title (for example `Artist - [Karaoke]`) are reported as skipped instead of added as blank rows
- Keyboard shortcuts keep working after a button, slider or link receives focus. Keys owned by the focused control are left alone (`Space`/`Enter` still activate buttons, arrows still adjust sliders and selects, typing in search is untouched), and `Esc` now clears the search field
- LRC `[offset:±ms]` tags are applied in the documented direction, and Enhanced LRC inline `<mm:ss.xx>` word timings now drive word highlighting
- **Add files** and drag-and-drop now add to the loaded library instead of replacing it; a rebuilt track replaces its old entry, and repeated scan warnings are deduplicated

> **Upstream history:** The releases below are inherited from [KaraokeEternal](https://github.com/bhj/KaraokeEternal) and describe its hosted server product — accounts, rooms, QR joining, the server-side media scanner and the React client. This fork removed all of that; only [README.md](../README.md) and [openspec/specs/](../openspec/specs/) describe what applies to this app today.

## v2.0.2 (2026-02-14)

- **(App)** Star counts are now shown in the Queue view
- **(App)** Fixed incorrect room password on sign-in (thanks [@omarcruzpantoja](https://github.com/omarcruzpantoja))
- **(App)** Fixed potential duplicate rooms during initial setup (thanks **mjmeans**)
- **(Server)** Now uses Node.js's built-in SQLite, improving performance and cross-arch compatibility
- **(Server)** Now uses Node.js's built-in argon2 for password hashing; passwords will be migrated from bcrypt on sign-in

## v2.0.1 (2026-01-10)

- Obligatory bug fixes and performance improvements

## v2.0.0 (2025-12-26)

**Sponsored by**: [candre23](https://github.com/candre23), [nellisdev](https://github.com/nellisdev), [astrobyte](https://github.com/astrobyte), [jfeldhamer](https://github.com/jfeldhamer), [cubandaddy](https://github.com/cubandaddy), [Backroads4Me](https://github.com/Backroads4Me) and other private sponsors. Thank you! If you have fun with it, please consider [sponsoring](https://www.karaoke-eternal.com/sponsor).

### Guest accounts and QR codes

Joining the party is now faster and easier. The player supports QR codes that link directly to a room, where singers can now (finally!) join as guests. Admins can also choose whether a room allows guests and/or new standard users, or only existing users.

### Videos + visualizer

Visualizations are now supported with video files. By automatically detecting a video's background color and making it transparent, visualizer effects can be displayed behind the lyrics. This works best on videos with solid color backgrounds, and can be enabled by selecting "Allow video background keying" in the media folder's preferences.

### Improved queue management

Enhancements to the queue include:

- The queue can be restarted from any previously played song, or the beginning of the current song
- All upcoming songs for a user can be removed at once by long-pressing the *Remove* or *Skip* buttons
- When a standard user or guest signs out, their upcoming songs are now automatically removed from the queue

### Metadata parser changes

Previously, the metadata parser (which uses filenames or tags to determine artist names and song titles) could be customized via `_kes.v1.js` files which were essentially arbitrary JavaScript. They were run in a sandbox to limit their functionality, but that sandbox was deprecated, and the overall approach was complex.

In v2, the parser instead uses `_kes.v2.json` files. These JSON files allow the same basic configuration, in addition to simple string replacement and "templating" of artist names and song titles. See the docs for more information. As always, the best approach is to properly name/tag media, but customizing the parser can help in specific cases.

### Other features and fixes

- **(Server)** Zipped MP3+G media is now supported
- **(Server)** Media folders can now be watched for changes, as well as manually scanned individually
- **(Server)** Fixed an error when listing drives on Windows due to removal of `wmic` (thanks Microsoft! /s)
- **(Server)** Usernames/emails are no longer case sensitive (thanks **gazugafan**)
- **(Library)** Songs that have already been played in the current session appear greyed
- **(Library)** Tapping a song that is already upcoming no longer queues it again
- **(Player)** Fixed incorrect calculation of ReplayGain values (thanks **laberning**)
- **(General)** Prevent auto-translation of some UI elements (thanks **laberning**)

This release includes contributions from [gazugafan](https://github.com/gazugafan), [gausie](https://github.com/gausie), [EffakT](https://github.com/EffakT) and [laberning](https://github.com/laberning), as well as testing by **mjmeans**. Thanks!

## v1.0.0 (2022-05-17)

Sponsored by: [consolecwby](https://github.com/consolecwby), [vze22jjw](https://github.com/vze22jjw). Thank you! If you have fun with it, please consider [sponsoring](https://www.karaoke-eternal.com/sponsor).

### New

- **Name**: Karaoke Forever is now Karaoke Eternal
- **(app)** User management interface
- **(app)** "Make user's next" button for upcoming songs
- **(app)** "Re-queue" button for played songs
- **(app)** Content-aware CD+Graphics backgrounds
- **(app)** Media folders can be prioritized via drag-and-drop
- **(app)** Added ~370 visualizer presets (now 472 total)
- **(app)** Summary is shown following a media scan
- **(server)** Custom URL path (subfolder) support (see `--urlPath` CLI option)
- **(server)** Custom database file path support (see `--data` CLI option)
- **(server)** Session key can be rotated on startup (see `--rotateKey` CLI option)
- **(server)** All CLI options now have equivalent environment variables

### Changed

- **(app)** Next-up singer's place is now reserved and won't be pre-empted
- **(server)** Uses one less process/helper
- **(server)** Media scanner performance is greatly improved when adding media
- **(server)** Improved client connection speed via library caching
- **(server)** Media scanner process is restricted to read-only database access
- **(server)** Fixed potential error when a non-admin user tries to remove one of their queued songs
- **(server)** Fixed potential SQLITE_BUSY errors while scanning media
- **(server)** Fixed error message when no artist/title delimiter in filename
- **(server)** Idle client socket connections no longer bounce

## v0.8.0 (2020-07-03)

### [Black Lives Matter.](https://blacklivesmatter.com)

### Sponsors

Massive thanks to this release's sponsors: [fulldecent](https://github.com/fulldecent), [vze22jjw](https://github.com/vze22jjw). If you have fun with it, please consider [sponsoring](https://www.karaoke-eternal.com/sponsor).

### New

- **(app)** [ReplayGain support](http://www.karaoke-eternal.com/docs/#preferences-admin-only). No more scrambling for the volume when a new song starts! With properly tagged media, the player can automatically minimize volume differences between songs.
- **(app)** Rooms can now be password-protected
- **(player)** CD+Graphics now have shadows, can be resized, and use less CPU
- **(player)** **(breaking)** Web Audio API support is now required (only for browsers running the player)
- **(server)** **(breaking)** Database will be migrated and no longer compatible with v0.7.x

### Changed

- **(app)** Reduced motion and improved accessibility of modals
- **(app)** Fixed status not respected when creating a new room
- **(player)** Visualizer sensitivity can now be set up to 200%
- **(player)** Fixed media possibly not (pre)loading in Firefox
- **(server)** Added minimum password length requirement (6) and removed limit
- **(server)** Fixed incorrect queue potentially emitted after setting preferred media
- **(server)** Improved filename parser and renamed config option `separator` to `delimiter`
- **(server)** Improved logging and made `3 (info)` the default log file level

## v0.7.4 (2019-12-30)

- Initial release on [npm](https://www.npmjs.com/package/karaoke-eternal)
- **(app)** Improved sign in/first run form
- **(app)** Added About panel with version and licenses
- **(app)** General style improvements
- **(server)** Improved field validation and error messages
- **(server)** Songs/artists without known media are no longer removed automatically after scan
- **(server)** Media in nonexistent paths are now removed after scan
- **(server)** Replace dep `squel` with `sqlate`

## v0.7.3 (2019-09-13)

- Initial public release :-D
