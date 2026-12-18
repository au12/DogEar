import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type DB = Database.Database;

const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT INTO meta (key, value) VALUES ('seq', '0');

  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    password_hash TEXT,
    color TEXT NOT NULL,
    totp_secret TEXT,
    totp_enabled INTEGER NOT NULL DEFAULT 0,
    totp_last_step INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    access_epoch INTEGER NOT NULL DEFAULT 1,
    prefs TEXT NOT NULL DEFAULT '{}',
    created_ms INTEGER NOT NULL,
    updated_ms INTEGER NOT NULL,
    password_changed_ms INTEGER
  );

  CREATE TABLE recovery_codes (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_ms INTEGER
  );
  CREATE INDEX recovery_codes_user ON recovery_codes(user_id);

  CREATE TABLE tokens (
    hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    created_ms INTEGER NOT NULL,
    expires_ms INTEGER NOT NULL,
    used_ms INTEGER
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'full',
    csrf TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    last_seen_ms INTEGER NOT NULL,
    expires_ms INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT,
    attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE throttle (
    key TEXT PRIMARY KEY,
    failures INTEGER NOT NULL,
    window_start_ms INTEGER NOT NULL,
    locked_until_ms INTEGER NOT NULL DEFAULT 0,
    lock_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE audit (
    id INTEGER PRIMARY KEY,
    ts_ms INTEGER NOT NULL,
    user_id INTEGER,
    username TEXT,
    ip TEXT,
    event TEXT NOT NULL,
    detail TEXT
  );
  CREATE INDEX audit_ts ON audit(ts_ms);

  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    space_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    rev INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    trash_id TEXT,
    created_ms INTEGER NOT NULL,
    updated_ms INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX folders_live_path ON folders(space_id, path) WHERE deleted = 0;
  CREATE INDEX folders_rev ON folders(rev);
  CREATE INDEX folders_parent ON folders(parent_id);

  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    space_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id TEXT NOT NULL,
    path TEXT NOT NULL,
    title TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    mtime_ms INTEGER NOT NULL DEFAULT 0,
    hash TEXT NOT NULL DEFAULT '',
    excerpt TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    rev INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    trash_id TEXT,
    created_ms INTEGER NOT NULL,
    updated_ms INTEGER NOT NULL,
    updated_by INTEGER
  );
  CREATE UNIQUE INDEX notes_live_path ON notes(space_id, path) WHERE deleted = 0;
  CREATE INDEX notes_folder ON notes(folder_id) WHERE deleted = 0;
  CREATE INDEX notes_rev ON notes(rev);

  CREATE VIRTUAL TABLE notes_fts USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2');

  CREATE TABLE note_tags (
    note_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (note_id, tag)
  ) WITHOUT ROWID;
  CREATE INDEX note_tags_tag ON note_tags(tag);

  CREATE TABLE note_links (
    note_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    target TEXT NOT NULL
  );
  CREATE INDEX note_links_target ON note_links(kind, target);
  CREATE INDEX note_links_note ON note_links(note_id);

  CREATE TABLE ydocs (
    note_id TEXT PRIMARY KEY,
    state BLOB NOT NULL,
    text_hash TEXT NOT NULL,
    updated_ms INTEGER NOT NULL
  );

  CREATE TABLE history (
    id INTEGER PRIMARY KEY,
    note_id TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    taken_ms INTEGER NOT NULL,
    authors TEXT NOT NULL DEFAULT '[]',
    reason TEXT NOT NULL DEFAULT 'edit',
    title TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL,
    content BLOB NOT NULL
  );
  CREATE INDEX history_note ON history(note_id, created_ms);

  CREATE TABLE shares (
    id INTEGER PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission TEXT NOT NULL CHECK (permission IN ('read', 'write')),
    created_ms INTEGER NOT NULL,
    created_by INTEGER,
    UNIQUE (folder_id, user_id)
  );
  CREATE INDEX shares_user ON shares(user_id);

  CREATE TABLE trash (
    id TEXT PRIMARY KEY,
    space_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('note', 'folder')),
    original_path TEXT NOT NULL,
    title TEXT NOT NULL,
    trashed_ms INTEGER NOT NULL,
    trashed_by INTEGER,
    note_id TEXT,
    folder_id TEXT,
    origin TEXT NOT NULL DEFAULT 'user',
    item_count INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX trash_space ON trash(space_id);
  `,
  // v2: whether the space's owner put a link in a note (see Store.fileAccess). Links that are
  // already there count as the owner's, so nothing that opens today stops opening.
  `ALTER TABLE note_links ADD COLUMN by_owner INTEGER NOT NULL DEFAULT 1;`,
];

export function openDb(file: string): DB {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  cacheStatements(db);
  return db;
}

/**
 * Reuses prepared statements. The code prepares its SQL where it runs it, which reads well
 * but costs a parse every time; on a first import of thousands of notes that was most of the work.
 * Statements are never put in raw/pluck/expand mode here, so sharing one is safe.
 */
function cacheStatements(db: DB): void {
  const prepare = db.prepare.bind(db);
  const cache = new Map<string, Database.Statement>();
  db.prepare = ((sql: string) => {
    let stmt = cache.get(sql);
    if (!stmt) {
      if (cache.size >= 500) cache.clear(); // SQL built from lists (IN (?, ?, …)) varies.
      stmt = prepare(sql);
      cache.set(sql, stmt);
    }
    return stmt;
  }) as DB['prepare'];
}

function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

export function nextRev(db: DB): number {
  const row = db.prepare(`UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'seq' RETURNING value`).get() as {
    value: string | number;
  };
  return Number(row.value);
}

export function currentRev(db: DB): number {
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'seq'`).get() as { value: string };
  return Number(row.value);
}

export function getSetting<T>(db: DB, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(db: DB, key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    JSON.stringify(value),
  );
}

/** Online backup to config/backups, keeping the newest `keep` files. */
export async function backupDb(db: DB, dir: string, keep = 7): Promise<string> {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const file = path.join(dir, `dogear-${stamp}.db`);
  await db.backup(file);
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^dogear-.*\.db$/.test(f))
    .sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(dir, f), { force: true });
  return file;
}
