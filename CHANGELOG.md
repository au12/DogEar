# Changelog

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
