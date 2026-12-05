#!/bin/sh
# Runs DogEar as PUID:PGID (Unraid: 99:100, nobody:users) so the notes it writes
# belong to you, not root. Started as a non-root user, it just runs.
set -eu

PUID="${PUID:-99}"
PGID="${PGID:-100}"
UMASK="${UMASK:-002}"
umask "$UMASK"

if [ "$(id -u)" = "0" ]; then
  if ! getent group "$PGID" >/dev/null 2>&1; then
    addgroup -g "$PGID" dogear
  fi
  group="$(getent group "$PGID" | cut -d: -f1)"
  if ! getent passwd "$PUID" >/dev/null 2>&1; then
    adduser -D -H -u "$PUID" -G "$group" -s /sbin/nologin dogear
  fi
  mkdir -p "$DOGEAR_CONFIG" "$DOGEAR_NOTES"
  # The config folder is DogEar's own. The notes folder is yours: only folders are handed
  # over, never the files in them, so a large library is never re-owned file by file.
  chown -R "$PUID:$PGID" "$DOGEAR_CONFIG" 2>/dev/null || true
  chown "$PUID:$PGID" "$DOGEAR_NOTES" 2>/dev/null || true
  for d in "$DOGEAR_NOTES"/*/; do
    [ -d "$d" ] && chown "$PUID:$PGID" "$d" 2>/dev/null || true
  done
  # Folders copied in as root (say, a Joplin export copied in the terminal) would be
  # read-only to DogEar. Notes are saved by replacing the file, which only needs the
  # folder to be writable, so only folders DogEar can't write to are handed over.
  find "$DOGEAR_NOTES" -mindepth 2 -type d ! -user "$PUID" ! -perm -0002 ! \( -group "$PGID" -perm -0020 \) \
    -exec chown "$PUID:$PGID" {} + 2>/dev/null || true
  if ! su-exec "$PUID:$PGID" sh -c "test -w '$DOGEAR_NOTES'"; then
    echo "dogear: user $PUID:$PGID can't write to $DOGEAR_NOTES. Check its permissions, or set PUID/PGID to its owner." >&2
  fi
  exec su-exec "$PUID:$PGID" "$@"
fi

exec "$@"
