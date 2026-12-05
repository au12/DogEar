DogEar now converts Joplin's own format by itself. Drop a `.jex` export, or a copy of a Joplin sync folder (file system, WebDAV or Nextcloud), into your folder in the notes share. A few seconds after the copying stops, each note becomes a file named after its title, in a folder for its notebook, with attachments in `_resources` under their original names and links rewritten to match. Tags, to-do status and dates are kept, and the original files are moved into a hidden `.joplin-import` folder.

Joplin's **MD - Markdown + Front Matter** export already comes named and sorted this way and still works as before.

```
docker pull ghcr.io/au12/dogear:1.1.0
```

See [Moving from Joplin](https://github.com/au12/DogEar#moving-from-joplin) in the README and the [changelog](https://github.com/au12/DogEar/blob/main/CHANGELOG.md).
