# Changelog

## 1.5.2 (2026-12-21)

The apps now keep everything for offline: every note, every picture and every attached file, whether or not you've opened it on that device. Update the server too: the apps ask it for the list of files.

- Android, iPhone, iPad and Mac: pictures and attached files (PDFs, documents, anything) are downloaded with the notes. Before, a picture was kept only once you'd looked at it, in the cache that the system clears when it wants space, and other files were never kept, so they needed a connection every time.
- Each download is checked against the server's size and version. One that's cut short is fetched again, a file that changes on the server is replaced, and one that no note uses any more is removed. Downloads go on where they stopped, and in the background when the system allows it.
- Settings, Offline says how many notes, and how many pictures and files, are on the device, so you can check before you travel. It also says if there isn't room for the rest.
- Pictures show at once from the device, instead of waiting for the server first. Away from home that could take many seconds a picture.
- One note that couldn't be synced (a very long one, say) no longer stops the notes after it from reaching the device.
- Web: the installed app opens and works offline again. One wrong entry in its list of files stopped browsers from setting up its offline mode (in 1.5.1, and maybe before). Installed as an app, it now keeps every picture and file too; a browser tab still keeps only the ones you've looked at.
- An attached Markdown file (`.md`) opens. DogEar used to look for a note by that name.
- iPhone, iPad and Mac: files with `#` or `%` in their name open.
- Signing out also removes the pictures and files kept on the device.

## 1.5.1 (2026-12-18)

A security release, from a penetration test and fuzzing of the server and the apps. Update soon if your DogEar is reachable from the internet. Details: [docs/security.md](docs/security.md).

- Server: one malformed request could stop DogEar, without signing in. A broken live-editing request is now refused instead.
- Sharing: someone you shared a notebook with could open any of your other notes and attachments by linking to them from the shared notebook, and copy your attachments into their own notes by moving a shared note there. Now a file opens for them only if it's in a notebook they can see, or it's an attachment that you linked from a note they can see (as with a Joplin import's `_resources`).
- Sharing: creating a note with the id of someone else's note showed its title and preview. It now only says the id is taken.
- Sign-in: wrong two-step codes are now limited per account (10, then a lock that doubles each time), not only per address, so someone who has your password can't keep guessing codes from many addresses.
- Requests: a path written with escapes (`/%61pi/…`) skipped the rate limit and the request checks, and an `X-Forwarded-Host` header could add to the page's security policy. Both fixed.
- Slow notes: a note full of brackets, backticks or dollar signs held the server up for seconds to minutes each time it was saved, and so did restoring an old version of a big note (40 seconds for 80 KB of changed text). Both now take a fraction of a second, and the parsers read code spans the way the page shows them.
- Search: searching for text with a control character in it failed. Fixed.
- Android: trusts only the system's certificate authorities, not ones added on the phone; uses plain http only for home-network and tailnet addresses (others switch to https); and opens only web and email links from notes.
- iPhone, iPad and Mac: plain http only for home-network and tailnet addresses (others switch to https). On the Mac, **Check for Updates…** installs an update only if it's signed by DogEar's own developer team.
- Container: installs the base image's security updates when it's built, and the Unraid template restarts DogEar if it ever stops on its own.
- Builds: third-party steps in CI are pinned to exact versions, and each job gets only the permissions it needs.

## 1.5.0 (2026-12-13)

- Mac: the app is signed with a Developer ID and notarized by Apple, so it opens without a warning, and macOS remembers what you've allowed it across updates.
- Mac, iPhone and iPad: the apps' ID is now `com.au12.dogear` (it was `io.github.au12.dogear`). On the Mac, install 1.5.0 by hand once, since 1.4.2's **Check for Updates…** won't take an app with a different ID; your notes, session and settings carry over, and updates after this one work as before. On an iPhone or iPad a sideloaded copy of 1.5.0 installs next to the old one: sign in again, then delete the old one.
- iPhone and iPad: each release is also uploaded to TestFlight, for installing from the TestFlight app (see [apple/README.md](apple/README.md#signing)).
- Mac: the sidebar's icons no longer flicker or vanish while Mission Control is open, and syncs that bring nothing new no longer rebuild the sidebar and note list.
- Mac: a new note's row in the list shows its whole preview instead of clipping it.

## 1.4.2 (2026-12-12)

- Mac: **Check for Updates…** in the DogEar menu. If there's a newer release on GitHub, DogEar downloads it, checks it, quits, puts the new version where the old one was, and opens again, with the open note's last changes kept. It only asks for anything if DogEar is in a folder you need an administrator's password to change. If you're already up to date, it says so.
- Mac: the app no longer runs in the App Sandbox, because a sandboxed app can't replace itself with an update. The first time 1.4.2 opens, it brings over the notes, the session and the settings the earlier version kept, so you stay signed in. (macOS may ask once whether DogEar can use data from the earlier version.) This version still has to be installed by hand once; updates after it come from **Check for Updates…**.

## 1.4.1 (2026-12-11)

- Mac: the formatting toolbar is tidy at any window size. Its buttons are all the same size and evenly spaced, in groups with thin dividers between them (text styles, lists and quotes, Insert), and it's one piece, so it no longer spills into the note's own buttons or the search field. As the note's column gets narrower, the bar steps down. First the text style's name becomes an icon, then the lists move into a menu, then everything but bold and italic moves under **More formatting**, and in a very narrow window it all goes into a single **Format** menu. Menus show what's on with a check mark.

## 1.4.0 (2026-12-09)

- A visual formula editor, on the web and in every app: formulas are typeset in the note as you write them, with no LaTeX to type. Type `/` for a fraction, `^` for a power, `_` for a subscript, `sqrt` for a root and `pi` or `alpha` for Greek letters, or pick fractions, powers, roots, absolute values, sums, integrals, limits, matrices and words from the bar under the formula, with symbols in five groups: basic, Greek, calculus, sets and logic, and arrows. The arrow keys move into and out of a formula, `Enter` or `Esc` finishes it, and a formula left empty goes away.
- On a phone or tablet, formulas get a keyboard of their own in DogEar's colours, with numbers, functions, symbols and Greek letters, and the formula's buttons above it.
- Formulas are still saved as LaTeX that KaTeX and Joplin understand. **LaTeX** in a formula's bar switches to its source, typeset as you type, and a formula the visual editor can't show opens as LaTeX, kept exactly as written. A formula you open and don't change is never rewritten.
- Android: notes open without a white flash. The page has the note's paper colour while it loads and shows once it's drawn, and a spare editor is kept ready, so notes open sooner too.
- Android: Back closes the formula keyboard before it closes the note, and a note's editor is let go when you leave the note (it used to stay in memory).

## 1.3.0 (2026-12-07)

- Apps for the iPhone, iPad and Mac (iOS 18 and macOS 15 or newer), attached to each release as `DogEar-<version>.ipa` and `DogEar-<version>-mac.zip`. They do everything the web app does: notebooks inside notebooks, the rich-text and Markdown editors, reading mode, live editing with cursors, dog-ears, tags, search, links between notes and the notes that link back, pictures and files, version history, sharing, the trash, your account and two-step sign-in, and people and security for admins. Notes are kept on the device and synced both ways, so everything works offline. The Mac app has a formatting toolbar, menus with keyboard shortcuts and its own Settings window. They're unsigned for now: see [apple/README.md](apple/README.md) for installing them, and for turning on signing (Developer ID for the Mac, TestFlight for the iPhone) with a few `gh secret set` commands.
- The Android app does everything the web app does too: version history with what changed and restoring, the notes that link to a note, reading mode and the Markdown editor, attachments, notebooks inside notebooks (making, renaming, moving and sharing them), tags, sorting, your account and colour, changing your password, two-step sign-in with recovery codes, where you're signed in, people and security for admins (invites, reset links, roles, the activity log, rescanning the notes folder) and the trash with previews.
- CI builds the iPhone, iPad and Mac apps on every push and tests them against a real server on iPhone and iPad simulators and on a Mac; the screenshots it takes are on the `screenshots-apple` branch.

## 1.2.3 (2026-12-06)

- Notes sit at the left of the page on a wide screen, instead of in the middle. To have them in the middle again, choose **Centered** under **Note position** in Settings, Appearance (in the Android app: Settings, Note position on wide screens).
- Android: the New note button has a name for screen readers.

## 1.2.2 (2026-12-05)

- Android: Back closes the notebook drawer. It used to go past it and close the app.
- The phone test in CI waits for each screen instead of assuming it's there, and when it fails it keeps a screenshot and the screen's layout with its logs.

## 1.2.1 (2026-12-05)

- The first GitHub release of 1.2, with everything listed under 1.2.0. The 1.2.0 build of the Android app failed (part of its source was missing from the repository), so 1.2.0 got a Docker image but no GitHub release or APK.
- The Android app is signed with DogEar's own release key.
- The signing instructions in `android/README.md` set the secrets up with the GitHub CLI.

## 1.2.0 (2026-12-05)

- A rich-text editor, now the default on the web: write the way you would in Evernote, with a toolbar (on a phone, a bar above the keyboard) for text styles, bold, italic, strikethrough, highlight, code, checklists, lists, quotes, code blocks, links, links to other notes, tables, dividers, pictures and formulas. Notes are still plain Markdown: only the blocks you edit are rewritten, and everything else stays exactly as it was. **Edit as Markdown** in a note's menu switches to the Markdown editor (and back).
- Math: `$…$` and `$$…$$` formulas in LaTeX are typeset with KaTeX in both editors, the reading view and the Android app, with a formula editor that has one-tap keys for fractions, roots, powers and symbols. Note previews in the list show formulas as readable text, and `#` or brackets inside a formula are no longer taken for tags and links.
- An Android app (Android 8 and newer), attached to each release as `DogEar-<version>.apk`: notes kept on the phone for offline use and synced both ways, the same editor, live editing, pictures, search, the trash, dark mode, sharing into DogEar from other apps and a New note shortcut.
- The Markdown editor gets a highlight button and a math button (`Ctrl Shift M`).
- `==highlights==` follow Joplin's rules: `==a == b==` is one highlight, and an escaped `\==` never closes one.
- CI builds the APK on every push and attaches it to releases, and runs the app on an emulated phone against a real server.

## 1.1.0 (2026-12-05)

- Converts Joplin's own format by itself. Drop a `.jex` export or a copy of a Joplin sync folder (file system, WebDAV, Nextcloud) into your notes folder, and each note becomes a file named after its title, in a folder for its notebook. Attachments keep their names, links between notes and to attachments are rewritten, and tags, to-do status and dates are kept. The original files are moved into a hidden `.joplin-import` folder.

## 1.0.0 (2026-12-05)

The first release.

- Notes are Markdown files named after their titles, in a folder per notebook, in a folder per person. Changes made to the files outside DogEar show up in the app, even in a note that's open.
- Share a notebook to read or to edit, and write in the same note at the same time, with each other's cursors.
- Installs as an app on phones and computers and works offline. Edits sync both ways when the connection is back and are merged with changes made meanwhile.
- Full-text search, tags, `[[wiki links]]` with autocomplete and backlinks, and links that follow a note when it's renamed or moved.
- Pictures and attachments, checklists, tables, a reading view, dark mode and dog-ears (bookmarks).
- A trash, including for files deleted outside DogEar, and version history for every note.
- Invite-only accounts, two-step sign-in with recovery codes, rate-limited sign-in, an activity log and log lines for fail2ban.
- Reads a Joplin "Markdown + Front Matter" export as it is, including its `_resources` folder and front matter dates and tags.
- Unraid template, and an image for amd64 and arm64 at `ghcr.io/au12/dogear`.
