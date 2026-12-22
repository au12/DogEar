<p align="center">
  <img src="icon.png" width="96" height="96" alt="">
</p>

<h1 align="center">DogEar</h1>

<p align="center">
  Notes you write like in a word processor, keep as plain Markdown files, and can write together in real time.<br>
  Self-hosted in one container, with apps for Android, iPhone, iPad and Mac. Made for Unraid, safe behind a reverse proxy.
</p>

<p align="center">
  <img src="docs/screenshots/desktop-together.jpg" width="900" alt="Alex and Sam editing the same grocery list at once; Sam's cursor and name show in Alex's window">
</p>

> **dog-ear** *(verb)*: to fold down the corner of a page so you can find it again.

## Why DogEar

- **No Markdown to type.** Write the way you would in Evernote: a toolbar (on a phone, a bar above the keyboard) for bold, headings, checklists, lists, quotes, links, tables, pictures and formulas, and what you see is the note. It's saved as plain Markdown, and what the editor has no button for (HTML, front matter and the like) is kept exactly as it was written. If you'd rather type Markdown, **Edit as Markdown** in a note's menu switches to a Markdown editor (on that device, until you switch back).
- **Math, without LaTeX.** Formulas are typeset in the note as you write them. Type `/` for a fraction, `^` for a power, `sqrt` for a root and `pi` or `alpha` for Greek letters, or pick fractions, roots, sums, integrals, limits, matrices and symbols from the bar under the formula; on a phone or tablet, formulas get a keyboard of their own. They're saved as LaTeX, `$…$` inside a line and `$$…$$` on their own, so they show in the reading view, in every app and in Joplin, and **LaTeX** opens a formula's source if you'd rather type it. Joplin notes with math come across as they are.
- **Apps for Android, iPhone, iPad and Mac.** Native apps that keep your notes on the device for offline use, with the same editor and live editing, and everything the web app does. See [Android app](#android-app) and [iPhone, iPad and Mac](#iphone-ipad-and-mac).
- **Your notes are files.** Every note is a Markdown file named after its title, in a folder for its notebook: `notes/adam/Work/Quote checklist.md`. Open them in any editor, over SMB, in VS Code or Obsidian, and DogEar picks up the change, even in a note someone has open. Your notes never live in a database, so a corrupt database can't take them with it.
- **Write together, live.** Share a notebook and you both type in the same note at the same time, with each other's cursor and name, like Google Docs. Edits are merged character by character, so nobody's typing is lost and there are no conflict copies.
- **Offline, both ways.** Install DogEar as an app on your phone or computer. Your notes stay on the device, with every picture and file in them: open and edit them with no signal, and everything syncs in both directions when you're back, merged with whatever changed meanwhile.
- **Built for a knowledge base.** Notebooks inside notebooks, `#tags`, `[[wiki links]]` with autocomplete and backlinks, full-text search, pictures and attachments, checklists, tables and a reading view. Rename or move a note and the links to it follow.
- **Hard to lose anything.** Deleted notes and notebooks go to a trash, including files deleted over the network, and every note keeps a version history you can compare and restore.
- **Safe on the internet.** Two-step sign-in, invite-only accounts, argon2id passwords, rate-limited sign-in, a strict content security policy and an activity log. See [Security](#security).
- **Dog-ears.** Fold down a note's corner to bookmark it. Dog-eared notes have their own list.

| | |
|---|---|
| ![A note with a picture and a checklist](docs/screenshots/desktop-note.jpg) | ![Sharing a notebook](docs/screenshots/desktop-share.jpg) |
| A note: pictures, checklists, tags | Share a notebook to read or to edit |
| ![Search](docs/screenshots/desktop-search.jpg) | ![Version history](docs/screenshots/desktop-history.jpg) |
| Search titles and text | Version history, with what changed |
| ![Editing offline](docs/screenshots/desktop-offline.jpg) | ![Dark mode](docs/screenshots/desktop-dark.jpg) |
| Offline: kept on the device, sent when you're back | Dark mode |
| ![A note with formulas](docs/screenshots/desktop-math.jpg) | ![People and security](docs/screenshots/desktop-people.jpg) |
| Formulas, typeset as you write them: no LaTeX needed | People, invites and two-step sign-in |

<p align="center">
  <img src="docs/screenshots/mobile-list.jpg" width="19%" alt="All notes on a phone">
  <img src="docs/screenshots/mobile-notebooks.jpg" width="19%" alt="Notebooks and tags on a phone">
  <img src="docs/screenshots/mobile-note.jpg" width="19%" alt="Editing a shared list on a phone">
  <img src="docs/screenshots/mobile-checklist.jpg" width="19%" alt="A checklist on a phone">
  <img src="docs/screenshots/mobile-dark.jpg" width="19%" alt="Dark mode on a phone">
</p>

## DogEar or Joplin?

DogEar was written to replace Joplin for a household. Here's the honest comparison.

| | DogEar | Joplin |
|---|---|---|
| Where notes live | `.md` files named after their titles, in a folder per notebook | A database; files only when you export |
| Writing | A rich-text editor (no Markdown needed), or a Markdown editor | A Markdown editor with a preview, or a rich-text editor |
| Math | A visual formula editor, typeset as you write (LaTeX if you want it) | LaTeX, in the preview |
| Two people in one note | Live, with cursors, like Google Docs | Shared notebooks sync, but edits made at the same time become conflict copies |
| Editing files outside the app | Yes, and the change shows up in the app | Only through an export and import |
| Offline | The apps and the installed web app keep your notes, pictures and files on the device | Native apps, fully offline |
| Apps | Android, iPhone, iPad and Mac, and a web app you install from the browser (Windows, Linux and the rest) | Native apps for Windows, macOS, Linux, Android and iOS |
| End-to-end encryption | No: the server reads plain files, which is the point | Yes |
| Web clipper, plugins | No | Yes |

If you depend on end-to-end encryption, the web clipper, plugins or a native app for Windows or Linux, stay with Joplin. If you want your notes as ordinary files and want to write in the same note with someone else, that's what DogEar is for.

## Install

### Unraid

1. Open a terminal on the server (the `>_` button at the top right of the Unraid web UI) and fetch the template:
   ```sh
   wget -O /boot/config/plugins/dockerMan/templates-user/my-DogEar.xml \
     https://raw.githubusercontent.com/au12/DogEar/main/unraid/dogear.xml
   ```
2. In the **Docker** tab, choose **Add Container**, then pick **DogEar** from the **Template** list.
3. Check the two folders. **Notes** (`/mnt/user/notes`) is where the Markdown files go; put it on a share you back up. **App data** (`/mnt/user/appdata/dogear`) holds accounts and the search index.
4. If you'll reach DogEar through a reverse proxy, fill in **Public address**, for example `https://notes.example.com`. Then **Apply**.
5. Open the container's log (click the DogEar icon, then **Logs**). It shows a one-time setup code. Open DogEar at `http://<server>:3643`, enter the code, and create your account. You're the admin.
6. To add someone, open the menu by your name, choose **People and security**, then **Add a person**. DogEar makes an invite link to send them; it works for 7 days, and they choose their own password.

The image is `ghcr.io/au12/dogear:latest`, built for amd64 and arm64.

### Docker Compose

```yaml
services:
  dogear:
    image: ghcr.io/au12/dogear:latest
    container_name: dogear
    restart: unless-stopped
    ports:
      - "3643:3643"
    volumes:
      - ./notes:/notes     # your Markdown files
      - ./config:/config   # accounts, search index, history, backups
    environment:
      PUID: "1000"
      PGID: "1000"
      TZ: America/New_York
      # DOGEAR_BASE_URL: https://notes.example.com   # set when behind a reverse proxy
    security_opt:
      - no-new-privileges:true
```

`PUID` and `PGID` should own your notes folder (Unraid: `99` and `100`). The container starts as root only to hand the folders to that user, then drops to it.

### Behind a reverse proxy

DogEar is meant to be reached over HTTPS through a proxy. In **Nginx Proxy Manager**:

1. Add a proxy host for your domain. Scheme `http`, your server's IP, port `3643`.
2. Turn on **Websockets Support**. Live editing runs over it; without it, DogEar can't send changes while a note is open and shows itself as offline.
3. Leave **Cache Assets** off. It makes the proxy cache pictures by file extension and ignore DogEar's private caching headers, so a picture from a private note could be served to anyone who asks for its address.
4. On the **SSL** tab, request a certificate and turn on **Force SSL**.
5. Set `DOGEAR_BASE_URL` to the public address (`https://notes.example.com`). It's used for invite links and to check that requests come from DogEar's own pages. Once everything works over HTTPS, set `DOGEAR_HSTS=true`.

DogEar believes the client address your proxy reports (for rate limiting and the activity log) only when the proxy is on a private network, which covers a proxy on the same Unraid server or LAN. If yours isn't, list its address in `DOGEAR_TRUSTED_PROXIES`.

Other proxies work the same way. Caddy needs nothing more than `reverse_proxy <server>:3643`. With plain nginx, pass the `Upgrade` and `Connection` headers for WebSockets and raise `client_max_body_size` to your largest attachment.

## Android app

On your phone, download `DogEar-<version>.apk` from the [latest release](https://github.com/au12/DogEar/releases/latest) and open it; Android asks once to allow installing apps from your browser. Sign in with your server's address, the one you use in the browser: `https://notes.example.com`, or `http://192.168.1.10:3643` at home. To update, install the newer APK over it.

- Your notes, and every picture and file in them, are kept on the phone, so they open and can be written in with no signal. **Settings** says when everything is there. Changes sync both ways when you're back, merged with whatever changed meanwhile. (Settings can keep only what you've opened instead.)
- The same editor as the web app, with a formatting bar above the keyboard: checklists, lists, links, pictures and formulas, text styles under **T**, and tables, dividers, code, quotes and links to other notes under **+**.
- A formula keyboard for math: fractions, powers, roots, functions, symbols and Greek letters, typeset as you tap them.
- Write in a note at the same time as someone else, with their cursor.
- Pictures from the phone, scaled to a sensible size before they're uploaded.
- Share text or a link from any app to make a note of it, or long-press the app icon for **New note**.
- Notebooks, dog-ears, search (on the phone when you're offline), the trash, dark mode, three text sizes, and notes at the left or in the middle of a wide screen.

If your server asks everyone to use two-step sign-in, set it up on the web first; after that the app asks for the code. Building the app yourself, and signing it: [android/README.md](android/README.md).

<p align="center">
  <img src="docs/screenshots/android-editor-math.jpg" width="24%" alt="The Diffraction limit note on a phone, with its formulas typeset">
  <img src="docs/screenshots/android-editor-formula.jpg" width="24%" alt="Editing a formula on a phone: typeset as it's written, with the formula keyboard below it">
  <img src="docs/screenshots/android-editor-toolbar.jpg" width="24%" alt="Writing a checklist on a phone, with the formatting bar and text styles above the keyboard">
  <img src="docs/screenshots/android-editor-dark.jpg" width="24%" alt="A note with a table and code in dark mode on a phone">
</p>

## iPhone, iPad and Mac

Each release has `DogEar-<version>.ipa` for the iPhone and iPad (iOS 18 or newer) and `DogEar-<version>-mac.zip` for the Mac (macOS 15 or newer, Apple silicon and Intel). They do everything the web app does, keep your notes on the device with every picture and file in them so it all works offline, and edit live with everyone else.

- On a Mac: the notebooks, the list and the note side by side, a formatting toolbar, menus with keyboard shortcuts, Settings in its own window, and **Check for Updates…** in the DogEar menu, which installs a newer release and reopens by itself.
- On an iPhone: one column at a time, a formatting bar above the keyboard, swipe a note to dog-ear it or move it to the trash, and **New note** when you press and hold the app icon.
- On an iPad: all three columns, in either orientation.
- `dogear://new?title=…&text=…` makes a note from a Shortcut.

The apps aren't signed with an Apple Developer account yet. Install the `.ipa` with AltStore or Sideloadly, which sign it with your Apple ID; the Mac app opens once you allow it in System Settings, Privacy & Security. Details, building them yourself, and turning on signing (Developer ID and TestFlight) with the GitHub CLI: [apple/README.md](apple/README.md).

<p align="center">
  <img src="docs/screenshots/mac-note.jpg" width="52%" alt="The Mac app: notebooks, the list and a note with formulas side by side">
  <img src="docs/screenshots/ipad-note.jpg" width="46%" alt="The iPad app: notebooks, the list and a note with formulas side by side">
</p>

<p align="center">
  <img src="docs/screenshots/iphone-notebooks.jpg" width="24%" alt="Notebooks and tags on an iPhone">
  <img src="docs/screenshots/iphone-checklist.jpg" width="24%" alt="A checklist on an iPhone">
  <img src="docs/screenshots/iphone-note.jpg" width="24%" alt="A note with formulas on an iPhone">
  <img src="docs/screenshots/iphone-dark.jpg" width="24%" alt="The dark theme on an iPhone">
</p>

## Moving from Joplin

Copy any of these into your folder in the notes share, `/mnt/user/notes/<your username>/`, or into a folder inside it if you want your notebooks to land there:

- **A Markdown export.** In Joplin, choose **File → Export all → MD - Markdown + Front Matter**. Joplin writes each note as a file named after its title, in a folder per notebook, with pictures in `_resources`, and DogEar uses it as it is.
- **A JEX export.** Choose **File → Export all → JEX - Joplin Export File** and drop the `.jex` file in.
- **A copy of your Joplin sync folder**, if Joplin syncs to a folder, WebDAV or Nextcloud on your server.

The last two are in Joplin's own format, where every note is a file named after an ID, like `3f2a…9c.md`, with no folders. DogEar sorts that out by itself a few seconds after the copying stops:

- each note becomes `Title.md` in the folder for its notebook, and notebooks inside notebooks become folders inside folders;
- attachments go into `_resources` under their original names;
- links between notes and to attachments are rewritten to point at the new files;
- two notes with the same title in one notebook become `Title.md` and `Title (2).md`, and the older one keeps the plain name;
- notes in Joplin's trash are left out, and conflict copies go into a **Conflicts** notebook.

The original files are moved into a hidden `.joplin-import` folder, never deleted; remove it when you're happy with the result. Dropping in the same export twice doesn't make duplicates. The container log says how many notes, notebooks and attachments were converted.

A sync folder from Joplin with end-to-end encryption turned on can't be read; DogEar skips those notes and says how many in the log. Use one of the exports instead, since Joplin writes them decrypted.

Whichever way you choose, links keep working, and tags, to-do status, and created and updated dates come across in the front matter at the top of each file. When you share a notebook, the other person can open the pictures its notes use, and nothing else in `_resources`.

Copy over the network share if you can. Files copied in the Unraid terminal belong to root, so DogEar can show them but not save changes to them until it restarts; when it starts, it takes over any folders in the notes folder it can't write to (just the folders, not the files in them) and warns in its log about any it still can't.

Any other folder of Markdown files can be copied in the same way, an Obsidian vault included: `[[wiki links]]` and `#tags` carry over. Obsidian's `![[picture.png]]` embeds aren't supported yet; standard `![](picture.png)` images are.

## How it stores things

```
/notes                          ← the Notes folder
  adam/                         ← one folder per person, named after their username
    Ideas.md                    ← a note that isn't in a notebook ("Unfiled")
    Work/                       ← a notebook
      Quote checklist.md
      Customer visits/          ← notebooks can hold notebooks
      _attachments/             ← pictures and files added to notes in this notebook
    .trash/                     ← deleted notes, until the trash is emptied
    .joplin-import/             ← Joplin's original files, kept after converting them
/config                         ← the App data folder
  dogear.db                     ← accounts, sharing, version history, the search index
  secret.key                    ← encrypts two-step sign-in secrets; keep it with dogear.db
  backups/                      ← a copy of dogear.db every night, the last 7 kept
```

A shared notebook stays in its owner's folder; the people it's shared with see it under **Shared with you**. Files and folders whose names start with `.`, `@`, `#` or `~` are ignored, so Unraid's and macOS's own files don't show up as notes.

DogEar writes files atomically (to a temporary file, then renamed into place), so a crash never leaves a half-written note. It watches the folder for changes and also rescans it every 10 minutes, in case a change arrives in a way the watcher can't see.

You don't need Redis or another database. SQLite, in WAL mode with full-text search, is plenty for one server. In testing with 10,000 notes (40 MB), the first scan took about 4 seconds, a restart about half a second, and a search about 50 ms.

## Configuration

All settings are environment variables. The Unraid template has the common ones.

| Variable | Default | What it does |
|---|---|---|
| `DOGEAR_BASE_URL` | | The address you use through your reverse proxy, like `https://notes.example.com`. Used in invite links and to check where requests come from. |
| `PUID` / `PGID` | `99` / `100` | The user and group that own the notes and app data. |
| `UMASK` | `002` | Permissions for new files. `002` lets the `users` group edit notes over SMB. |
| `TZ` | | Your time zone. |
| `DOGEAR_TRUSTED_PROXIES` | `loopback,linklocal,uniquelocal` | Proxies whose `X-Forwarded-For` header is believed: comma-separated IPs or CIDR ranges. The default is private networks. |
| `DOGEAR_HSTS` | `false` | Send a `Strict-Transport-Security` header. Turn on once you only use HTTPS. |
| `DOGEAR_MAX_UPLOAD_MB` | `50` | Largest picture or file you can attach. |
| `DOGEAR_TRASH_DAYS` | `30` | Days deleted notes stay in the trash. |
| `DOGEAR_SESSION_DAYS` | `30` | Days a device stays signed in without being used. |
| `DOGEAR_WATCH_POLLING` | `false` | Check for outside changes by polling. Turn on if edits made over the network aren't noticed. |
| `DOGEAR_RESCAN_MINUTES` | `10` | How often the whole folder is rescanned. `0` turns it off. |
| `DOGEAR_ADMIN_USER` / `DOGEAR_ADMIN_PASSWORD` | | Creates the first admin account without the setup code. Only used while there are no accounts. |
| `DOGEAR_LOG_LEVEL` | `info` | `debug` for more detail in the log. |
| `PORT` | `3643` | Port inside the container. |

## Security

- **Accounts.** There's no public sign-up. The admin adds people and sends them an invite link (good for 7 days) or a password reset link (2 days). Passwords need at least 10 characters and are hashed with argon2id.
- **Two-step sign-in.** Any authenticator app, plus 10 one-time recovery codes. A code can't be used twice. The admin can require two-step sign-in for everyone.
- **Guessing passwords.** Sign-in attempts are limited per account and per address, and wrong two-step codes per account, with lockouts that double each time. Every failure is logged in a line fail2ban or CrowdSec can match: `dogear-security: authentication failure for "name" from 203.0.113.7`.
- **Sessions.** Random tokens, stored hashed, in an HttpOnly cookie that is `__Host-` prefixed and Secure over HTTPS. Settings lists every device you're signed in on, and you can sign any of them out.
- **Requests.** Every change needs a per-session token and must come from DogEar's own pages, so other sites can't act for you. The live-editing connection checks the origin and the session too, and closes when access to a note is removed.
- **The page.** A content security policy with no inline scripts and no third-party content, `X-Content-Type-Options`, a strict referrer policy, and no framing.
- **Files.** Paths can't escape your notes folder. Attachments are served with a sandboxing policy, and anything that isn't safe to show is downloaded instead. People open only the files in notebooks they can see, and attachments the owner linked from a note they can see.
- **The container.** Runs as `PUID:PGID`, not root, with `no-new-privileges`, and restarts if it stops.
- **Activity.** Sign-ins, sharing and admin actions are recorded under **People and security → Activity**.

A checklist for running DogEar on the internet, and the latest security review: [docs/security.md](docs/security.md).

What DogEar doesn't do: encrypt your notes. They're plain files on your server, readable by anyone who can read that share. If that matters, use Unraid's encrypted drives.

## Backups

Back up two folders: the notes folder with the rest of your shares, and the app data folder (the Appdata Backup plugin covers it). DogEar copies its database to `/config/backups` every night, so a backup taken while it runs is safe.

If you ever lose the app data folder, your notes are untouched. Create the accounts again with the same usernames and DogEar picks each person's folder back up; you'll need to share notebooks again, and version history starts over.

## Keyboard shortcuts

| Keys | Does |
|---|---|
| `Ctrl K` or `Ctrl P` | Search and jump to a note (in a note, `Ctrl K` adds a link, so use `Ctrl P`) |
| `N` or `Ctrl Alt N` | New note |
| `/` | Search |
| `Ctrl B` / `Ctrl I` / `Ctrl E` | Bold, italic, code |
| `Ctrl Shift X` / `Ctrl Shift H` | Strikethrough, highlight |
| `Ctrl Shift M` | A formula (in the rich-text editor, `Enter` or `Esc` finishes it) |
| `Ctrl Enter` | Tick or untick a checkbox |
| `Ctrl Shift 9` / `8` / `7` | Checklist, bulleted list, numbered list (rich-text editor) |
| `Ctrl Alt 1` / `2` / `3`, `Ctrl Alt 0` | Title, heading, subheading, back to text (rich-text editor; in the Markdown editor, `Ctrl Alt H` cycles headings) |
| `Tab` / `Shift Tab` | Indent or outdent a list item |
| `Ctrl Z` / `Ctrl Shift Z` | Undo, redo |

On a Mac, use `⌘` for `Ctrl`.

## Development

```sh
npm ci --ignore-scripts
npm run dev:server   # the server on :3643, with notes and data in ./data
npm run dev          # the web app with hot reload on :5173
npm test             # server and editor tests, including the editor fuzz tests
npm run typecheck
npm run build        # what the Docker image runs
npm run build:mobile # the note editor for the Android app (see android/README.md)
npm run build:apple  # the note editor for the iPhone, iPad and Mac apps (see apple/README.md)
```

The server is Node 22 with Fastify, Hocuspocus and Yjs for live editing, and SQLite through better-sqlite3. The web app is Preact, with ProseMirror for the rich-text editor and CodeMirror 6 for the Markdown one; formulas are typeset with KaTeX and edited with MathLive. The Android app is Kotlin and Jetpack Compose, and the iPhone, iPad and Mac apps are SwiftUI on a plain-Foundation data layer, all with the same rich-text editor in a web view. `scripts/demo-notes.sh` writes the demo library used for the screenshots.

The rich-text editor never owns the note: the Markdown is the note, and the editor shows it, changes only the blocks you edit, and writes everything else back as it was. Its tests are mostly generated: random Markdown is opened, edited with random keystrokes and commands while random edits arrive from someone else, and after every step what's on screen has to match what the saved Markdown would show when opened again. `FUZZ_RUNS=2000 npm test` runs more of them.

Every push to `main` publishes `ghcr.io/au12/dogear:latest` and builds the apps. The Android app is tested on an emulated phone and the iPhone, iPad and Mac apps on simulators and a Mac, each against a real server (the screenshots they take are on the [`screenshots`](https://github.com/au12/DogEar/tree/screenshots) and [`screenshots-apple`](https://github.com/au12/DogEar/tree/screenshots-apple) branches). Changing the number in `VERSION` publishes that version's tags and a GitHub release with the apps attached.

## License

MIT
