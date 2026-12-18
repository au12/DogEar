# Security

DogEar is meant to be safe to put on the internet. The [README](../README.md#security) lists what protects your notes; this page has a checklist for running it in public and the results of the latest security review.

## Running DogEar on the internet

1. **HTTPS only.** Put it behind a reverse proxy with a real certificate (Nginx Proxy Manager with Let's Encrypt is fine) and turn on **Websockets Support** for the proxy host.
2. **Tell it its address.** Set `DOGEAR_BASE_URL` to the address you use, like `https://notes.example.com`.
3. **Turn on HSTS** with `DOGEAR_HSTS=true` once you only use HTTPS.
4. **Require two-step sign-in** for everyone: **People and security → Require two-step sign-in**.
5. **Restart it if it stops.** Docker Compose has `restart: unless-stopped`. On Unraid, add `--restart=unless-stopped` to **Extra Parameters** (new installs from the template have it).
6. **Ban guessers.** Every failed sign-in is logged as `dogear-security: authentication failure for "name" from 203.0.113.7`, for fail2ban or CrowdSec to match.
7. **Keep it updated,** and keep backups (see [Backups](../README.md#backups)).

## Review of December 2026 (version 1.5.1)

A penetration test and fuzzing of 1.5.0, run against a local copy with two accounts, one sharing a notebook with the other, and a review of the web, Android, iPhone, iPad and Mac apps' code.

What was tried:

- **Sign-in and sessions**: password and two-step guessing from many addresses, session fixation, reuse after sign-out and password change, cookie flags, cross-site requests, username timing.
- **Between accounts**: every note, notebook, share, history, trash, search, file and admin route as the other person, with and without a share; links, moves and renames that reach outside a shared notebook; ids of the other person's notes.
- **Fuzzing**: 30,000 requests with odd values (huge, empty, wrong types, control characters, path tricks, prototype keys) across every route, signed in and not; 6,000 garbage frames on the live-editing connection; 35 kinds of broken HTTP and WebSocket requests at the protocol level.
- **Slow inputs**: every function that reads a whole note, timed on notes built to be slow (runs of brackets, backticks, dollar signs and the like), and the text diff on big unrelated texts.
- **Uploads and files**: script in SVG, HTML and other files, path tricks in names, size and field limits.
- **The rest**: dependencies (`npm audit`), the container, the CI workflow, and the apps' storage, network settings, web views, link handling and Mac updater.

What was found, and fixed in 1.5.1:

| | Problem | Fix |
|---|---|---|
| Critical | One request with a malformed target on the live-editing path (`//[::x`) stopped the server, without signing in. | The upgrade handler can't throw any more; broken requests get a 400. |
| High | Someone with write access to a shared notebook could link to any note or file of the owner's from it, then open it through `/api/files`. | A file opens only if it's in a notebook you can see, or it's in an attachments folder and the space's owner linked it from a note you can see. DogEar now records who added each link. |
| High | Moving a shared note into your own notes copied every file it linked to, from anywhere in the owner's space. | Only files the person moving it could already open come along. |
| Medium | Creating a note with the id of someone else's note returned that note's title, path and preview. | It answers that the id is taken. |
| Medium | Wrong two-step codes were limited per address, and a right password reset the per-account count, so someone with the password could guess from many addresses. | A per-account limit that only a right code clears: 10 wrong codes, then a lock that doubles each time. |
| Medium | A path with escapes (`/%61pi/auth/login`) reached the API but skipped its checks: the rate limit, the origin and request-header checks, and `no-store`. | API requests are recognised by the route they reach. |
| Medium | Notes full of brackets, backticks or dollar signs held the server up on every save: 3 seconds for 128 KB, minutes for more. | The parsers now take time in proportion to a note's length; tested at 200 KB of the worst inputs. |
| Medium | Restoring an old version of a big note held the server up while it worked out the change (40 seconds for 80 KB of different text). | The change is worked out line by line, or replaced whole, past a budget of about a tenth of a second. |
| Low | An `X-Forwarded-Host` header (which a proxy passes on from the client) went into the page's security policy as it was, so it could add directives. | Only a plain host name is used. |
| Low | Searching for text with a control character in it failed. | Control characters are ignored. |
| Low | Android trusted certificate authorities added on the phone; Android, iPhone, iPad and Mac used plain http for any numeric address, also on the internet; Android opened any kind of link from a note (`tel:`, other apps' links). | System authorities only; plain http only for home-network and tailnet addresses; web and email links only. |
| Low | The Mac's **Check for Updates…** accepted an update signed by anyone, then ran it without Gatekeeper's check. | It must be signed by the same developer team as the app. |
| Low | CI ran third-party actions by tag with write access to the repository and signing secrets around. | Pinned to commits; each job gets only the permissions it needs. |

What held up: sessions (new token at every sign-in, gone after sign-out and a password change, fixation refused), cross-site request checks, path tricks in file and upload names, file serving (scripts in SVGs can't run, HTML and scripts download, `nosniff`), upload limits, share permissions and moves, the live-editing connection's checks, and sign-in timing (an unknown name takes as long as a wrong password).

Left as they are:

- `npm audit` reports five moderate advisories, all in a build-time Vite plugin that only reads DogEar's own pages; the server's dependencies have none.
- Notes aren't encrypted on the server: they're plain files. Use Unraid's encrypted drives if that matters.
- A link's author is taken from who saved the note. If you and someone you share with edit the same note in the same couple of seconds, a link they add can be saved as yours.
- The Android and Apple changes were checked by their tests in CI, not on devices.

The problems above have tests that fail without their fixes: [server/test/security.test.ts](../server/test/security.test.ts), [server/test/slow-text.test.ts](../server/test/slow-text.test.ts) and [shared/textdiff.test.ts](../shared/textdiff.test.ts).
