# DogEar

Self-hosted notes, kept as plain Markdown files, shared and edited live; safe to put on the internet. The README describes it; this file holds rules for working on it.

## Security rules

From the review of December 2026 ([docs/security.md](docs/security.md)). Each has tests that fail if it's broken.

- **Nothing that reads a whole note may take more than time in proportion to its length.** The server does one thing at a time, and these run on every save. No regex where two parts can match the same characters over a long run (`[^\]]*` inside `\[…\]` with more brackets after it, a label and a destination that can both take `[`); scan with `indexOf` and sticky regexes instead. `server/test/slow-text.test.ts` times every such function on 200 KB of the worst inputs: add new ones there.
- **Diff text with `boundedDiff` (shared/textdiff.ts), never with fast-diff directly.** fast-diff is quadratic on unrelated texts and recurses forever on lone surrogates.
- **The WebSocket `upgrade` listener must never throw:** an exception there stops the process. Keep the try around it.
- **Recognise API requests with `isApiRequest`** (the route reached, not only the raw path: the router decodes `/%61pi/…`).
- **Hosts from headers go through `requestHost`** before they reach a header, a policy or a link.
- **Files of someone else's space** open only when they're in a notebook the person can read, or they're in an attachments folder and linked by the space's owner (`note_links.by_owner`). Links keep who first wrote them; a move to another space forgets that, and DogEar's own rewrites only pass on the owner's links. Don't widen this.
- **A client-chosen id must never reveal something the caller can't read.**
- **Apps:** plain http only to home-network and tailnet hosts (`Api.isHomeHost`, `Names.isHomeHost`); notes open only web and email links outside the app (Apple also `tel:`); the Mac updater installs only builds signed by the running app's team.
- **CI:** third-party actions pinned to a commit with the tag in a comment; each job declares only the permissions it needs.

## Offline rules

The apps keep **every** note, picture and file, opened before or not. Adam relies on it.

- **Never keep anything for offline in a cache folder** (`cacheDir`, Caches): the system empties those. Files live in `FileStore` (Android `noBackupFilesDir/files`, Apple Application Support), and in the `dogear-files-kept` cache of the installed web app.
- **`/api/offline-files` is the list to keep**, from `fileTargets` in `server/src/markdown.ts`. A new way of putting a file in a note has to be added there (and to `offline-files.test.ts`), or that file is missing offline. It never lists what `fileAccess` would refuse.
- **A file counts as kept only when its size and tag match the list.** Settings, Offline shows the counts from what's on the disk, never from what was attempted.
- **The device's copy is shown first,** without waiting for the server.
- Tests: `OfflineTest` (Android) and `testEverythingIsHereWithTheServerGone` (Apple) sync, take the server away, and open everything.
- `sw.js` may only list files the build wrote (checked in `vite.config.ts`): one 404 and no browser installs it.

## Releases

Bump `VERSION` and `MARKETING_VERSION` in `apple/project.yml`, add the `CHANGELOG.md` entry, and rewrite `docs/release-notes.md` (the GitHub release's text) in the same commit.
