import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { type DB, currentRev, nextRev } from './db.js';
import {
  HttpError,
  KeyedLock,
  baseRel,
  contentHash,
  joinRel,
  newId,
  parentRel,
  safeAttachmentName,
  safeName,
  splitRel,
  uniqueName,
} from './util.js';
import {
  ATTACHMENTS_DIR,
  TRASH_DIR,
  existsSync,
  fileEtag,
  isAssetDirName,
  isIgnoredName,
  readText,
  resolveIn,
  writeFileAtomic,
} from './fsutil.js';
import {
  allTags,
  fileTargets,
  findLinks,
  frontMatterDate,
  linkTargets,
  makeExcerpt,
  rebaseRelativeLinks,
  relativeUrl,
  resolveRelative,
  rewriteLinks,
  splitFrontMatter,
} from './markdown.js';

export interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: 'admin' | 'user';
  password_hash: string | null;
  color: string;
  totp_secret: string | null;
  totp_enabled: number;
  totp_last_step: number;
  disabled: number;
  access_epoch: number;
  prefs: string;
  created_ms: number;
  updated_ms: number;
  password_changed_ms: number | null;
}

export interface FolderRow {
  id: string;
  space_id: number;
  path: string;
  parent_id: string | null;
  name: string;
  rev: number;
  deleted: number;
  trash_id: string | null;
  created_ms: number;
  updated_ms: number;
}

export interface NoteRow {
  rowid: number;
  id: string;
  space_id: number;
  folder_id: string;
  path: string;
  title: string;
  size: number;
  mtime_ms: number;
  hash: string;
  excerpt: string;
  tags: string;
  rev: number;
  deleted: number;
  trash_id: string | null;
  created_ms: number;
  updated_ms: number;
  updated_by: number | null;
}

export interface TrashRow {
  id: string;
  space_id: number;
  kind: 'note' | 'folder';
  original_path: string;
  title: string;
  trashed_ms: number;
  trashed_by: number | null;
  note_id: string | null;
  folder_id: string | null;
  origin: 'user' | 'external';
  item_count: number;
}

export type Access = 'owner' | 'write' | 'read';
const RANK: Record<Access, number> = { read: 1, write: 2, owner: 3 };

export interface StoreHooks {
  /** Something in this space changed: tell everyone who can see it. */
  spaceChanged(spaceId: number): void;
  /** These users gained or lost access to something: they must resync fully. */
  accessChanged(userIds: number[]): void;
  /** A note was trashed or deleted: drop live editing sessions. */
  noteGone(noteId: string): void;
  /** A user lost access to notes in a space (share removed/narrowed). */
  accessRevoked(userId: number, spaceId: number): void;
  /** Applies a text edit through the live document so collaborators see it. */
  editText?(noteId: string, mutate: (text: string) => string, reason: string): Promise<boolean>;
}

const NOTE_COLS = 'rowid, *';

export interface NoteDTO {
  id: string;
  spaceId: number;
  folderId: string;
  path: string;
  title: string;
  excerpt: string;
  tags: string[];
  size: number;
  createdMs: number;
  updatedMs: number;
  updatedBy: number | null;
  rev: number;
  writable: boolean;
}

export interface FolderDTO {
  id: string;
  spaceId: number;
  parentId: string | null;
  path: string;
  name: string;
  rev: number;
  access: Access;
}

export class Store {
  readonly lock = new KeyedLock();
  hooks: StoreHooks;

  constructor(
    readonly db: DB,
    readonly notesDir: string,
    hooks: Partial<StoreHooks> = {},
  ) {
    this.hooks = {
      spaceChanged: () => {},
      accessChanged: () => {},
      noteGone: () => {},
      accessRevoked: () => {},
      ...hooks,
    };
  }

  // ---------------------------------------------------------------- users & spaces

  user(id: number): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }

  users(): UserRow[] {
    return this.db.prepare('SELECT * FROM users ORDER BY id').all() as UserRow[];
  }

  spaceRoot(spaceId: number): string {
    const u = this.user(spaceId);
    if (!u) throw new HttpError(404, 'No such space');
    return path.join(this.notesDir, u.username);
  }

  withSpace<T>(spaceId: number, fn: () => Promise<T> | T): Promise<T> {
    return this.lock.run(`space:${spaceId}`, fn);
  }

  /** Runs with both spaces locked, always in id order to avoid deadlocks. */
  withSpaces<T>(a: number, b: number, fn: () => Promise<T> | T): Promise<T> {
    if (a === b) return this.withSpace(a, fn);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    return this.withSpace(lo, () => this.withSpace(hi, fn));
  }

  async ensureSpace(userId: number): Promise<FolderRow> {
    const root = this.spaceRoot(userId);
    await fsp.mkdir(root, { recursive: true });
    return this.ensureFolderPath(userId, '');
  }

  // ---------------------------------------------------------------- lookups

  note(id: string): NoteRow | undefined {
    return this.db.prepare(`SELECT ${NOTE_COLS} FROM notes WHERE id = ?`).get(id) as NoteRow | undefined;
  }

  noteByPath(spaceId: number, rel: string): NoteRow | undefined {
    return this.db.prepare(`SELECT ${NOTE_COLS} FROM notes WHERE space_id = ? AND path = ? AND deleted = 0`).get(spaceId, rel) as
      | NoteRow
      | undefined;
  }

  folder(id: string): FolderRow | undefined {
    return this.db.prepare('SELECT * FROM folders WHERE id = ?').get(id) as FolderRow | undefined;
  }

  folderByPath(spaceId: number, rel: string): FolderRow | undefined {
    return this.db.prepare('SELECT * FROM folders WHERE space_id = ? AND path = ? AND deleted = 0').get(spaceId, rel) as
      | FolderRow
      | undefined;
  }

  rootFolder(spaceId: number): FolderRow | undefined {
    return this.folderByPath(spaceId, '');
  }

  private liveNotesUnder(spaceId: number, prefix: string): NoteRow[] {
    if (prefix === '') return this.db.prepare(`SELECT ${NOTE_COLS} FROM notes WHERE space_id = ? AND deleted = 0`).all(spaceId) as NoteRow[];
    return this.db
      .prepare(`SELECT ${NOTE_COLS} FROM notes WHERE space_id = ? AND deleted = 0 AND (path LIKE ? ESCAPE '\\')`)
      .all(spaceId, `${likeEscape(prefix)}/%`) as NoteRow[];
  }

  private liveFoldersUnder(spaceId: number, prefix: string, includeSelf = true): FolderRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM folders WHERE space_id = ? AND deleted = 0 AND (path = ? OR path LIKE ? ESCAPE '\\')`)
      .all(spaceId, prefix, prefix === '' ? '%' : `${likeEscape(prefix)}/%`) as FolderRow[];
    return includeSelf ? rows : rows.filter((r) => r.path !== prefix);
  }

  /** Creates folder rows (not directories) for a path and its ancestors as needed. */
  ensureFolderPath(spaceId: number, rel: string): FolderRow {
    const existing = this.folderByPath(spaceId, rel);
    if (existing) return existing;
    const parent = rel === '' ? null : this.ensureFolderPath(spaceId, parentRel(rel));
    const now = Date.now();
    const row: FolderRow = {
      id: newId(),
      space_id: spaceId,
      path: rel,
      parent_id: parent?.id ?? null,
      name: rel === '' ? '' : baseRel(rel),
      rev: nextRev(this.db),
      deleted: 0,
      trash_id: null,
      created_ms: now,
      updated_ms: now,
    };
    this.db
      .prepare(
        `INSERT INTO folders (id, space_id, path, parent_id, name, rev, deleted, trash_id, created_ms, updated_ms)
         VALUES (@id, @space_id, @path, @parent_id, @name, @rev, 0, NULL, @created_ms, @updated_ms)`,
      )
      .run(row);
    return row;
  }

  // ---------------------------------------------------------------- access control

  private sharePrefixes(userId: number, spaceId: number): Array<{ path: string; permission: 'read' | 'write'; folderId: string }> {
    return this.db
      .prepare(
        `SELECT f.path AS path, s.permission AS permission, f.id AS folderId FROM shares s
         JOIN folders f ON f.id = s.folder_id
         WHERE s.user_id = ? AND f.space_id = ? AND f.deleted = 0`,
      )
      .all(userId, spaceId) as Array<{ path: string; permission: 'read' | 'write'; folderId: string }>;
  }

  accessFor(userId: number, spaceId: number, folderPath: string): Access | null {
    if (spaceId === userId) return 'owner';
    let best: Access | null = null;
    for (const s of this.sharePrefixes(userId, spaceId)) {
      if (s.path === '' || folderPath === s.path || folderPath.startsWith(`${s.path}/`)) {
        if (!best || RANK[s.permission] > RANK[best]) best = s.permission;
      }
    }
    return best;
  }

  access(userId: number, folder: FolderRow): Access | null {
    if (folder.deleted) return null;
    return this.accessFor(userId, folder.space_id, folder.path);
  }

  /** True if `folder` is exactly the root of a share given to this (non-owner) user. */
  isShareRootFor(userId: number, folder: FolderRow): boolean {
    return !!this.db.prepare('SELECT 1 FROM shares WHERE folder_id = ? AND user_id = ?').get(folder.id, userId);
  }

  requireFolder(userId: number, folderId: string, need: Access): { folder: FolderRow; access: Access } {
    const folder = this.folder(folderId);
    const access = folder ? this.access(userId, folder) : null;
    if (!folder || !access) throw new HttpError(404, 'Notebook not found');
    if (RANK[access] < RANK[need]) throw new HttpError(403, need === 'owner' ? 'Only the owner can do that' : 'This notebook is read-only for you');
    return { folder, access };
  }

  requireNote(userId: number, noteId: string, need: Access): { note: NoteRow; folder: FolderRow; access: Access } {
    const note = this.note(noteId);
    if (!note || note.deleted) throw new HttpError(404, 'Note not found');
    const folder = this.folder(note.folder_id);
    const access = folder ? this.access(userId, folder) : null;
    if (!folder || !access) throw new HttpError(404, 'Note not found');
    if (RANK[access] < RANK[need]) throw new HttpError(403, 'This note is read-only for you');
    return { note, folder, access };
  }

  /** Users (other than the owner) who can see something in this space. */
  audience(spaceId: number): number[] {
    const rows = this.db
      .prepare(`SELECT DISTINCT s.user_id AS id FROM shares s JOIN folders f ON f.id = s.folder_id WHERE f.space_id = ?`)
      .all(spaceId) as Array<{ id: number }>;
    return [spaceId, ...rows.map((r) => r.id).filter((id) => id !== spaceId)];
  }

  /** Can this user read a file (attachment) at a space-relative path? */
  fileAccess(userId: number, spaceId: number, rel: string): boolean {
    const parts = splitRel(rel);
    if (!parts || parts.length === 0) return false;
    // Hidden or system segments are never served, except attachment folders.
    for (const p of parts.slice(0, -1)) if (isIgnoredName(p)) return false;
    if (isIgnoredName(parts[parts.length - 1])) return false;
    if (spaceId === userId) return true;
    const assetIdx = parts.findIndex((p) => isAssetDirName(p));
    const folderPath = (assetIdx >= 0 ? parts.slice(0, assetIdx) : parts.slice(0, -1)).join('/');
    if (this.accessFor(userId, spaceId, folderPath)) return true;
    // Joplin keeps attachments in one _resources folder, outside the notebooks you'd share, so a
    // file in an attachments folder also opens for anyone who can read a note linking to it,
    // when the space's owner wrote that link. Never a note, and never a link someone else
    // added: before, a link written into a shared note opened any note or file of the owner's.
    if (assetIdx < 0 || /\.md$/i.test(parts[parts.length - 1])) return false;
    const rows = this.db
      .prepare(
        `SELECT DISTINCT n.folder_id AS folderId FROM note_links l JOIN notes n ON n.id = l.note_id
         WHERE l.kind = 'path' AND l.target = ? AND l.by_owner = 1 AND n.space_id = ? AND n.deleted = 0`,
      )
      .all(rel, spaceId) as Array<{ folderId: string }>;
    for (const r of rows) {
      const f = this.folder(r.folderId);
      if (f && this.access(userId, f)) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- DTOs

  noteDTO(n: NoteRow, access: Access | null): NoteDTO {
    let tags: string[] = [];
    try {
      tags = JSON.parse(n.tags);
    } catch {
      /* ignore */
    }
    return {
      id: n.id,
      spaceId: n.space_id,
      folderId: n.folder_id,
      path: n.path,
      title: n.title,
      excerpt: n.excerpt,
      tags,
      size: n.size,
      createdMs: n.created_ms,
      updatedMs: n.updated_ms,
      updatedBy: n.updated_by,
      rev: n.rev,
      writable: access === 'owner' || access === 'write',
    };
  }

  folderDTO(f: FolderRow, access: Access): FolderDTO {
    return { id: f.id, spaceId: f.space_id, parentId: f.parent_id, path: f.path, name: f.name, rev: f.rev, access };
  }

  // ---------------------------------------------------------------- indexing

  /** Updates everything derived from a note's text: size, hash, excerpt, tags, links, search. */
  indexContent(note: NoteRow, text: string, stat?: { size: number; mtimeMs: number }, opts: { keepLinks?: boolean } = {}): NoteRow {
    const tags = allTags(text);
    const excerpt = makeExcerpt(text, note.title);
    const links = linkTargets(text, note.path);
    const hash = contentHash(text);
    const size = stat?.size ?? Buffer.byteLength(text);
    const mtime = Math.floor(stat?.mtimeMs ?? note.mtime_ms);
    const db = this.db;
    db.transaction(() => {
      db.prepare('UPDATE notes SET hash = ?, size = ?, mtime_ms = ?, excerpt = ?, tags = ? WHERE id = ?').run(
        hash,
        size,
        mtime,
        excerpt,
        JSON.stringify(tags),
        note.id,
      );
      db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(note.rowid);
      db.prepare('INSERT INTO notes_fts (rowid, title, body) VALUES (?, ?, ?)').run(note.rowid, note.title, text);
      db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(note.id);
      const insTag = db.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)');
      for (const t of tags) insTag.run(note.id, t);
      if (opts.keepLinks) return;
      // A link keeps who first put it there. A new one is the owner's when the owner saved this
      // text, and not when someone the note is shared with did. When DogEar saved it (links
      // rewritten after a move or rename, a change on disk), new links are the owner's only if
      // every link they replaced was: a rewrite mustn't turn someone else's link into the owner's.
      const before = new Map<string, number>();
      const old = db.prepare("SELECT target, by_owner FROM note_links WHERE note_id = ? AND kind = 'path'").all(note.id) as Array<{
        target: string;
        by_owner: number;
      }>;
      for (const r of old) before.set(r.target, Math.max(before.get(r.target) ?? 0, r.by_owner));
      const kept = new Set(links.paths);
      const replacedOthers = [...before].some(([t, mine]) => mine === 0 && !kept.has(t));
      const ownerWrote = note.updated_by === note.space_id || (note.updated_by === null && !replacedOthers) ? 1 : 0;
      db.prepare('DELETE FROM note_links WHERE note_id = ?').run(note.id);
      const insLink = db.prepare('INSERT INTO note_links (note_id, kind, target, by_owner) VALUES (?, ?, ?, ?)');
      for (const w of links.wiki) insLink.run(note.id, 'wiki', w, 1);
      for (const p of links.paths) insLink.run(note.id, 'path', p, before.get(p) ?? ownerWrote);
    })();
    return { ...note, hash, size, mtime_ms: mtime, excerpt, tags: JSON.stringify(tags) };
  }

  private unindex(noteId: string, rowid: number): void {
    this.db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(rowid);
    this.db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(noteId);
    this.db.prepare('DELETE FROM note_links WHERE note_id = ?').run(noteId);
  }

  /** Last indexed text of a note (used to keep a copy when a file vanishes). */
  indexedText(note: NoteRow): string | null {
    const row = this.db.prepare('SELECT body FROM notes_fts WHERE rowid = ?').get(note.rowid) as { body: string } | undefined;
    return row?.body ?? null;
  }

  noteAbs(note: NoteRow): string {
    return resolveIn(this.spaceRoot(note.space_id), note.path);
  }

  async readNote(note: NoteRow): Promise<string | null> {
    return readText(this.noteAbs(note));
  }

  // ---------------------------------------------------------------- notes discovered on disk

  /** Registers a note file found on disk (scanner/watcher). Caller holds the space lock. */
  registerNoteFromDisk(spaceId: number, rel: string, text: string, stat: { size: number; mtimeMs: number }, birthMs?: number): NoteRow {
    const folder = this.ensureFolderPath(spaceId, parentRel(rel));
    const { fm } = splitFrontMatter(text);
    // An imported file (a Joplin export, a restored backup) is often newer on disk than the
    // note itself, and its front matter knows better. Only trusted the first time we see it.
    const mtime = Math.floor(stat.mtimeMs);
    const updated = Math.min(frontMatterDate(fm, 'updated') ?? mtime, mtime);
    const created = Math.min(frontMatterDate(fm, 'created') ?? birthMs ?? mtime, updated, Date.now());
    const id = newId();
    const title = baseRel(rel).replace(/\.md$/i, '').normalize('NFC');
    this.db
      .prepare(
        `INSERT INTO notes (id, space_id, folder_id, path, title, rev, created_ms, updated_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, spaceId, folder.id, rel, title, nextRev(this.db), Math.floor(created), Math.floor(updated));
    return this.indexContent(this.note(id)!, text, stat);
  }

  /** A note's file changed outside DogEar. Caller holds the space lock. */
  updateFromDisk(note: NoteRow, text: string, stat: { size: number; mtimeMs: number }): NoteRow {
    this.db.prepare('UPDATE notes SET rev = ?, updated_ms = ?, updated_by = NULL WHERE id = ?').run(
      nextRev(this.db),
      Math.floor(stat.mtimeMs),
      note.id,
    );
    const updated = this.indexContent(this.note(note.id)!, text, stat);
    return updated;
  }

  /** Moves a note row to a new path discovered on disk (external rename). Caller holds the lock. */
  relocateFromDisk(note: NoteRow, rel: string): NoteRow {
    const folder = this.ensureFolderPath(note.space_id, parentRel(rel));
    const title = baseRel(rel).replace(/\.md$/i, '').normalize('NFC');
    this.db.prepare('UPDATE notes SET path = ?, folder_id = ?, title = ?, rev = ? WHERE id = ?').run(
      rel,
      folder.id,
      title,
      nextRev(this.db),
      note.id,
    );
    return this.note(note.id)!;
  }

  /** A note's file vanished outside DogEar: keep its last text in the trash. Caller holds the lock. */
  async recordExternalDeletion(note: NoteRow): Promise<void> {
    const text = this.indexedText(note) ?? '';
    const trashId = newId();
    const root = this.spaceRoot(note.space_id);
    const dir = path.join(root, TRASH_DIR, trashId);
    await fsp.mkdir(dir, { recursive: true });
    await writeFileAtomic(path.join(dir, baseRel(note.path)), text);
    await writeTrashInfo(dir, { kind: 'note', path: note.path, title: note.title, origin: 'external', noteId: note.id });
    const now = Date.now();
    this.db.transaction(() => {
      this.db.prepare('UPDATE notes SET deleted = 1, trash_id = ?, rev = ? WHERE id = ?').run(trashId, nextRev(this.db), note.id);
      this.unindex(note.id, note.rowid);
      this.db
        .prepare(
          `INSERT INTO trash (id, space_id, kind, original_path, title, trashed_ms, trashed_by, note_id, origin, item_count)
           VALUES (?, ?, 'note', ?, ?, ?, NULL, ?, 'external', 1)`,
        )
        .run(trashId, note.space_id, note.path, note.title, now, note.id);
    })();
    this.hooks.noteGone(note.id);
  }

  /**
   * Drops a note without a trash copy, for a file that should never have been a note
   * (Joplin's raw data, converted and moved away). Caller holds the lock.
   */
  forgetNote(note: NoteRow): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE notes SET deleted = 1, trash_id = NULL, rev = ? WHERE id = ?').run(nextRev(this.db), note.id);
      this.unindex(note.id, note.rowid);
      this.db.prepare('DELETE FROM ydocs WHERE note_id = ?').run(note.id);
      this.db.prepare('DELETE FROM history WHERE note_id = ?').run(note.id);
    })();
    this.hooks.noteGone(note.id);
  }

  /** A folder vanished outside DogEar. Notes inside are handled one by one. Caller holds the lock. */
  markFolderGone(folder: FolderRow): void {
    const rev = nextRev(this.db);
    const rows = this.liveFoldersUnder(folder.space_id, folder.path);
    const grantees = new Set<number>();
    for (const f of rows) {
      this.db.prepare('UPDATE folders SET deleted = 1, rev = ? WHERE id = ?').run(rev, f.id);
      for (const s of this.db.prepare('SELECT user_id FROM shares WHERE folder_id = ?').all(f.id) as Array<{ user_id: number }>)
        grantees.add(s.user_id);
    }
    if (grantees.size) this.bumpEpoch([...grantees]);
  }

  // ---------------------------------------------------------------- folders

  async createFolder(userId: number, parentId: string, name: string, id?: string): Promise<FolderRow> {
    const { folder: parent } = this.requireFolder(userId, parentId, 'write');
    return this.withSpace(parent.space_id, async () => {
      if (id) {
        const existing = this.folder(id);
        if (existing) {
          if (!existing.deleted && existing.parent_id === parent.id) return existing;
          throw new HttpError(409, 'A notebook with this id already exists');
        }
      }
      const fresh = this.folder(parent.id);
      if (!fresh || fresh.deleted) throw new HttpError(404, 'Notebook not found');
      const root = this.spaceRoot(parent.space_id);
      const parentAbs = resolveIn(root, fresh.path);
      await fsp.mkdir(parentAbs, { recursive: true });
      const base = safeName(name, 'New notebook');
      const dirName = uniqueName(
        base,
        '',
        (c) => existsSync(path.join(parentAbs, c)) || !!this.folderByPath(fresh.space_id, joinRel(fresh.path, c)),
      );
      await fsp.mkdir(path.join(parentAbs, dirName));
      const now = Date.now();
      const row: FolderRow = {
        id: id ?? newId(),
        space_id: fresh.space_id,
        path: joinRel(fresh.path, dirName),
        parent_id: fresh.id,
        name: dirName,
        rev: nextRev(this.db),
        deleted: 0,
        trash_id: null,
        created_ms: now,
        updated_ms: now,
      };
      this.db
        .prepare(
          `INSERT INTO folders (id, space_id, path, parent_id, name, rev, deleted, trash_id, created_ms, updated_ms)
           VALUES (@id, @space_id, @path, @parent_id, @name, @rev, 0, NULL, @created_ms, @updated_ms)`,
        )
        .run(row);
      this.hooks.spaceChanged(row.space_id);
      return row;
    });
  }

  async updateFolder(userId: number, folderId: string, change: { name?: string; parentId?: string }): Promise<FolderRow> {
    const { folder, access } = this.requireFolder(userId, folderId, 'write');
    if (folder.path === '') throw new HttpError(400, 'The top level cannot be renamed or moved');
    if (access !== 'owner' && this.isShareRootFor(userId, folder))
      throw new HttpError(403, 'Only the owner can rename or move a shared notebook');
    const target = change.parentId ? this.requireFolder(userId, change.parentId, 'write').folder : this.folder(folder.parent_id!)!;
    if (target.space_id !== folder.space_id) throw new HttpError(400, "Notebooks can't be moved to someone else's notes");
    if (target.id === folder.id || target.path === folder.path || target.path.startsWith(`${folder.path}/`))
      throw new HttpError(400, "A notebook can't be moved inside itself");

    const result = await this.withSpace(folder.space_id, async () => {
      const cur = this.folder(folder.id);
      const dest = this.folder(target.id);
      if (!cur || cur.deleted || !dest || dest.deleted) throw new HttpError(404, 'Notebook not found');
      const newBase = change.name !== undefined ? safeName(change.name, cur.name) : cur.name;
      if (dest.id === cur.parent_id && newBase === cur.name) return { row: cur, oldPath: cur.path, moved: false };
      const root = this.spaceRoot(cur.space_id);
      const destAbs = resolveIn(root, dest.path);
      const oldAbs = resolveIn(root, cur.path);
      const dirName = uniqueName(newBase, '', (c) => {
        const p = joinRel(dest.path, c);
        if (p === cur.path) return false;
        if (p.toLowerCase() === cur.path.toLowerCase() && dest.id === cur.parent_id) return false;
        return existsSync(path.join(destAbs, c)) || !!this.folderByPath(cur.space_id, p);
      });
      const newPath = joinRel(dest.path, dirName);
      await fsp.rename(oldAbs, path.join(destAbs, dirName));
      const rev = nextRev(this.db);
      const now = Date.now();
      const oldPath = cur.path;
      this.db.transaction(() => {
        for (const f of this.liveFoldersUnder(cur.space_id, oldPath, false)) {
          this.db.prepare('UPDATE folders SET path = ?, rev = ? WHERE id = ?').run(newPath + f.path.slice(oldPath.length), rev, f.id);
        }
        this.db
          .prepare('UPDATE folders SET path = ?, name = ?, parent_id = ?, rev = ?, updated_ms = ? WHERE id = ?')
          .run(newPath, dirName, dest.id, rev, now, cur.id);
        for (const n of this.liveNotesUnder(cur.space_id, oldPath)) {
          this.db.prepare('UPDATE notes SET path = ?, rev = ? WHERE id = ?').run(newPath + n.path.slice(oldPath.length), rev, n.id);
        }
      })();
      // Outgoing path links are stored resolved, so refresh them for the moved notes.
      for (const n of this.liveNotesUnder(cur.space_id, newPath)) {
        const text = await this.readNote(n);
        if (text !== null) this.indexContent(n, text);
      }
      this.hooks.spaceChanged(cur.space_id);
      return { row: this.folder(cur.id)!, oldPath, moved: dest.id !== cur.parent_id };
    });

    if (result.oldPath !== result.row.path) {
      await this.fixLinksAfterFolderMove(result.row.space_id, result.oldPath, result.row.path, result.moved);
    }
    return result.row;
  }

  private async fixLinksAfterFolderMove(spaceId: number, oldPrefix: string, newPrefix: string, parentChanged: boolean): Promise<void> {
    const edit = this.hooks.editText;
    if (!edit) return;
    const mapIn = (p: string) => (p === oldPrefix || p.startsWith(`${oldPrefix}/`) ? newPrefix + p.slice(oldPrefix.length) : p);
    const done = new Set<string>();
    if (parentChanged) {
      for (const n of this.liveNotesUnder(spaceId, newPrefix)) {
        const oldNotePath = oldPrefix + n.path.slice(newPrefix.length);
        done.add(n.id);
        await edit(n.id, (text) => rebaseRelativeLinks(text, oldNotePath, n.path, mapIn), 'move').catch(() => false);
      }
    }
    // Notes elsewhere that link into the moved notebook.
    const rows = this.db
      .prepare(
        `SELECT DISTINCT l.note_id AS id FROM note_links l JOIN notes n ON n.id = l.note_id
         WHERE l.kind = 'path' AND n.space_id = ? AND n.deleted = 0 AND (l.target = ? OR l.target LIKE ? ESCAPE '\\')`,
      )
      .all(spaceId, oldPrefix, `${likeEscape(oldPrefix)}/%`) as Array<{ id: string }>;
    for (const { id } of rows) {
      if (done.has(id)) continue;
      const n = this.note(id);
      if (!n || n.deleted) continue;
      await edit(
        id,
        (text) =>
          rewriteLinks(text, (url) => {
            const t = resolveRelative(n.path, url);
            if (t === null) return null;
            const mapped = mapIn(t);
            if (mapped === t) return null;
            const i = url.search(/[?#]/);
            return relativeUrl(n.path, mapped, i < 0 ? '' : url.slice(i));
          }),
        'move',
      ).catch(() => false);
    }
  }

  async trashFolder(userId: number, folderId: string): Promise<TrashRow> {
    const { folder, access } = this.requireFolder(userId, folderId, 'write');
    if (folder.path === '') throw new HttpError(400, 'The top level cannot be deleted');
    if (access !== 'owner' && this.isShareRootFor(userId, folder)) throw new HttpError(403, 'Only the owner can delete a shared notebook');
    const goneNotes: string[] = [];
    const row = await this.withSpace(folder.space_id, async () => {
      const cur = this.folder(folder.id);
      if (!cur || cur.deleted) throw new HttpError(404, 'Notebook not found');
      const root = this.spaceRoot(cur.space_id);
      const trashId = newId();
      const dir = path.join(root, TRASH_DIR, trashId);
      await fsp.mkdir(dir, { recursive: true });
      await fsp.rename(resolveIn(root, cur.path), path.join(dir, cur.name));
      await writeTrashInfo(dir, { kind: 'folder', path: cur.path, title: cur.name, origin: 'user', by: userId, folderId: cur.id });
      const rev = nextRev(this.db);
      const notes = this.liveNotesUnder(cur.space_id, cur.path);
      const folders = this.liveFoldersUnder(cur.space_id, cur.path);
      const grantees = new Set<number>();
      const now = Date.now();
      this.db.transaction(() => {
        for (const f of folders) {
          this.db.prepare('UPDATE folders SET deleted = 1, trash_id = ?, rev = ? WHERE id = ?').run(trashId, rev, f.id);
          for (const s of this.db.prepare('SELECT user_id FROM shares WHERE folder_id = ?').all(f.id) as Array<{ user_id: number }>)
            grantees.add(s.user_id);
        }
        for (const n of notes) {
          this.db.prepare('UPDATE notes SET deleted = 1, trash_id = ?, rev = ? WHERE id = ?').run(trashId, rev, n.id);
          this.unindex(n.id, n.rowid);
          goneNotes.push(n.id);
        }
        this.db
          .prepare(
            `INSERT INTO trash (id, space_id, kind, original_path, title, trashed_ms, trashed_by, folder_id, origin, item_count)
             VALUES (?, ?, 'folder', ?, ?, ?, ?, ?, 'user', ?)`,
          )
          .run(trashId, cur.space_id, cur.path, cur.name, now, userId, cur.id, notes.length);
      })();
      if (grantees.size) this.bumpEpoch([...grantees]);
      this.hooks.spaceChanged(cur.space_id);
      return this.trashRow(trashId)!;
    });
    for (const id of goneNotes) this.hooks.noteGone(id);
    return row;
  }

  // ---------------------------------------------------------------- notes

  async createNote(
    userId: number,
    folderId: string,
    opts: { id?: string; title?: string; text?: string } = {},
  ): Promise<{ note: NoteRow; created: boolean }> {
    const { folder } = this.requireFolder(userId, folderId, 'write');
    return this.withSpace(folder.space_id, async () => {
      if (opts.id) {
        const existing = this.note(opts.id);
        if (existing) {
          // The same create sent again (an offline client retrying) gets its note back. Anyone
          // else's id is just taken: saying more would show them a note they can't open.
          const where = existing.deleted ? null : this.folder(existing.folder_id);
          if (where && this.access(userId, where)) return { note: existing, created: false };
          throw new HttpError(409, 'That note id is already taken');
        }
      }
      const cur = this.folder(folder.id);
      if (!cur || cur.deleted) throw new HttpError(404, 'Notebook not found');
      const root = this.spaceRoot(cur.space_id);
      const dirAbs = resolveIn(root, cur.path);
      await fsp.mkdir(dirAbs, { recursive: true });
      const base = safeName(opts.title ?? '', 'Untitled');
      const fileName = uniqueName(base, '.md', (c) => existsSync(path.join(dirAbs, c)) || !!this.noteByPath(cur.space_id, joinRel(cur.path, c)));
      const rel = joinRel(cur.path, fileName);
      const text = opts.text ?? '';
      await writeFileAtomic(path.join(dirAbs, fileName), text);
      const st = await fsp.lstat(path.join(dirAbs, fileName));
      const now = Date.now();
      const id = opts.id ?? newId();
      this.db
        .prepare(
          `INSERT INTO notes (id, space_id, folder_id, path, title, rev, created_ms, updated_ms, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, cur.space_id, cur.id, rel, fileName.slice(0, -3), nextRev(this.db), now, now, userId);
      const note = this.indexContent(this.note(id)!, text, { size: st.size, mtimeMs: st.mtimeMs });
      this.hooks.spaceChanged(cur.space_id);
      return { note, created: true };
    });
  }

  /** Writes new text for a note (from the live document). Caller holds the space lock. */
  async commitTextLocked(note: NoteRow, text: string, byUserId: number | null): Promise<NoteRow> {
    const abs = this.noteAbs(note);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await writeFileAtomic(abs, text);
    const st = await fsp.lstat(abs);
    const now = Date.now();
    this.db.prepare('UPDATE notes SET rev = ?, updated_ms = ?, updated_by = ? WHERE id = ?').run(nextRev(this.db), now, byUserId, note.id);
    const updated = this.indexContent(this.note(note.id)!, text, { size: st.size, mtimeMs: st.mtimeMs });
    this.hooks.spaceChanged(note.space_id);
    return updated;
  }

  async updateNote(userId: number, noteId: string, change: { title?: string; folderId?: string }): Promise<NoteRow> {
    const { note } = this.requireNote(userId, noteId, 'write');
    const dest = change.folderId ? this.requireFolder(userId, change.folderId, 'write').folder : this.folder(note.folder_id)!;
    const result = await this.withSpaces(note.space_id, dest.space_id, async () => {
      const cur = this.note(note.id);
      const d = this.folder(dest.id);
      if (!cur || cur.deleted) throw new HttpError(404, 'Note not found');
      if (!d || d.deleted) throw new HttpError(404, 'Notebook not found');
      const newBase = change.title !== undefined ? safeName(change.title, cur.title) : cur.title;
      if (d.id === cur.folder_id && newBase === cur.title) return { row: cur, old: cur, openable: null };
      const srcAbs = this.noteAbs(cur);
      const destDirAbs = resolveIn(this.spaceRoot(d.space_id), d.path);
      await fsp.mkdir(destDirAbs, { recursive: true });
      const fileName = uniqueName(newBase, '.md', (c) => {
        const p = joinRel(d.path, c);
        if (d.space_id === cur.space_id && p === cur.path) return false;
        if (d.space_id === cur.space_id && d.id === cur.folder_id && p.toLowerCase() === cur.path.toLowerCase()) return false;
        return existsSync(path.join(destDirAbs, c)) || !!this.noteByPath(d.space_id, p);
      });
      const destAbs = path.join(destDirAbs, fileName);
      // Going to someone else's notes: note which linked files the mover can open where they are
      // now (their attachments come along), and forget who wrote the links, since a path names
      // a different file in the other space.
      let openable: Set<string> | null = null;
      if (cur.space_id !== d.space_id) {
        openable = new Set();
        const before = (await readText(srcAbs)) ?? '';
        for (const l of findLinks(before)) {
          if (l.kind !== 'md') continue;
          const t = resolveRelative(cur.path, l.target);
          if (t && this.fileAccess(userId, cur.space_id, t)) openable.add(t);
        }
        this.db.prepare('DELETE FROM note_links WHERE note_id = ?').run(cur.id);
      }
      await moveFile(srcAbs, destAbs);
      const rel = joinRel(d.path, fileName);
      const now = Date.now();
      this.db
        .prepare('UPDATE notes SET space_id = ?, folder_id = ?, path = ?, title = ?, rev = ?, updated_ms = ?, updated_by = ? WHERE id = ?')
        .run(d.space_id, d.id, rel, fileName.slice(0, -3), nextRev(this.db), now, userId, cur.id);
      const moved = this.note(cur.id)!;
      const text = (await readText(destAbs)) ?? '';
      // Within a space the links still point where they did: their rows stay as they are until
      // fixLinksAfterNoteMove rewrites them for the new place, so they keep who wrote them.
      const indexed = this.indexContent(moved, text, undefined, { keepLinks: cur.space_id === d.space_id });
      if (cur.space_id !== d.space_id) {
        this.hooks.spaceChanged(cur.space_id);
        // People who could see it only through a share of the old space may have lost it.
        for (const uid of this.audience(cur.space_id)) this.hooks.accessRevoked(uid, cur.space_id);
      }
      this.hooks.spaceChanged(d.space_id);
      return { row: indexed, old: cur, openable };
    });

    const { row, old, openable } = result;
    if (row.path !== old.path || row.space_id !== old.space_id) await this.fixLinksAfterNoteMove(old, row, openable ?? new Set());
    return this.note(row.id)!;
  }

  private async fixLinksAfterNoteMove(old: NoteRow, now: NoteRow, openable: Set<string>): Promise<void> {
    const edit = this.hooks.editText;
    if (!edit) return;
    const folderChanged = parentRel(old.path) !== parentRel(now.path) || old.space_id !== now.space_id;
    if (folderChanged) {
      if (old.space_id === now.space_id) {
        await edit(now.id, (text) => rebaseRelativeLinks(text, old.path, now.path), 'move').catch(() => false);
      } else {
        await this.copyAttachmentsAcrossSpaces(old, now, openable).catch(() => false);
      }
    }
    if (old.space_id === now.space_id) {
      // Notes that link to this one by path.
      const rows = this.db
        .prepare(
          `SELECT DISTINCT l.note_id AS id FROM note_links l JOIN notes n ON n.id = l.note_id
           WHERE l.kind = 'path' AND l.target = ? AND n.space_id = ? AND n.deleted = 0 AND n.id != ?`,
        )
        .all(old.path, old.space_id, now.id) as Array<{ id: string }>;
      for (const { id } of rows) {
        const n = this.note(id);
        if (!n) continue;
        await edit(
          id,
          (text) =>
            rewriteLinks(text, (url) => {
              if (resolveRelative(n.path, url) !== old.path) return null;
              const i = url.search(/[?#]/);
              return relativeUrl(n.path, now.path, i < 0 ? '' : url.slice(i));
            }),
          'rename',
        ).catch(() => false);
      }
    }
    if (old.title !== now.title) {
      // [[Old title]] → [[New title]], unless another note still answers to the old title.
      const clash = this.db
        .prepare('SELECT 1 FROM notes WHERE space_id = ? AND deleted = 0 AND id != ? AND title = ? COLLATE NOCASE')
        .get(old.space_id, now.id, old.title);
      if (!clash) {
        const key = old.title.toLowerCase().normalize('NFC');
        const rows = this.db
          .prepare(
            `SELECT DISTINCT l.note_id AS id FROM note_links l JOIN notes n ON n.id = l.note_id
             WHERE l.kind = 'wiki' AND l.target = ? AND n.space_id IN (?, ?) AND n.deleted = 0`,
          )
          .all(key, old.space_id, now.space_id) as Array<{ id: string }>;
        for (const { id } of rows) {
          await edit(
            id,
            (text) => rewriteLinks(text, () => null, (t) => (t.toLowerCase().normalize('NFC') === key ? now.title : null)),
            'rename',
          ).catch(() => false);
        }
      }
    }
  }

  /**
   * Moving a note to another person's notes: bring its attachments along, the ones the person
   * moving it can open. Before, every file the note linked to came along, so moving a shared
   * note into your own notes copied out whatever of the owner's you had linked it to.
   */
  private async copyAttachmentsAcrossSpaces(old: NoteRow, now: NoteRow, openable: Set<string>): Promise<void> {
    const edit = this.hooks.editText;
    if (!edit) return;
    const oldRoot = this.spaceRoot(old.space_id);
    const newRoot = this.spaceRoot(now.space_id);
    const destDir = path.join(path.dirname(resolveIn(newRoot, now.path)), ATTACHMENTS_DIR);
    const copied = new Map<string, string>();
    const text = await this.readNote(now);
    if (text === null) return;
    for (const l of findLinks(text)) {
      if (l.kind !== 'md') continue;
      const t = resolveRelative(old.path, l.target);
      if (!t || /\.md$/i.test(t) || copied.has(t)) continue;
      if (!openable.has(t)) continue;
      const src = resolveIn(oldRoot, t);
      const st = await fsp.lstat(src).catch(() => null);
      if (!st?.isFile()) continue;
      await fsp.mkdir(destDir, { recursive: true });
      const name = uniqueName(path.parse(safeAttachmentName(baseRel(t))).name, path.extname(baseRel(t)).toLowerCase(), (c) =>
        existsSync(path.join(destDir, c)),
      );
      await fsp.copyFile(src, path.join(destDir, name));
      copied.set(t, joinRel(parentRel(now.path), ATTACHMENTS_DIR, name));
    }
    await edit(
      now.id,
      (t) =>
        rewriteLinks(t, (url) => {
          const target = resolveRelative(old.path, url);
          if (!target) return null;
          const i = url.search(/[?#]/);
          return relativeUrl(now.path, copied.get(target) ?? target, i < 0 ? '' : url.slice(i));
        }),
      'move',
    );
  }

  async trashNote(userId: number, noteId: string): Promise<TrashRow> {
    const { note } = this.requireNote(userId, noteId, 'write');
    const row = await this.withSpace(note.space_id, async () => {
      const cur = this.note(note.id);
      if (!cur || cur.deleted) throw new HttpError(404, 'Note not found');
      const root = this.spaceRoot(cur.space_id);
      const trashId = newId();
      const dir = path.join(root, TRASH_DIR, trashId);
      await fsp.mkdir(dir, { recursive: true });
      const abs = resolveIn(root, cur.path);
      if (existsSync(abs)) await fsp.rename(abs, path.join(dir, baseRel(cur.path)));
      else await writeFileAtomic(path.join(dir, baseRel(cur.path)), this.indexedText(cur) ?? '');
      await writeTrashInfo(dir, { kind: 'note', path: cur.path, title: cur.title, origin: 'user', by: userId, noteId: cur.id });
      const now = Date.now();
      this.db.transaction(() => {
        this.db.prepare('UPDATE notes SET deleted = 1, trash_id = ?, rev = ? WHERE id = ?').run(trashId, nextRev(this.db), cur.id);
        this.unindex(cur.id, cur.rowid);
        this.db
          .prepare(
            `INSERT INTO trash (id, space_id, kind, original_path, title, trashed_ms, trashed_by, note_id, origin, item_count)
             VALUES (?, ?, 'note', ?, ?, ?, ?, ?, 'user', 1)`,
          )
          .run(trashId, cur.space_id, cur.path, cur.title, now, userId, cur.id);
      })();
      this.hooks.spaceChanged(cur.space_id);
      return this.trashRow(trashId)!;
    });
    this.hooks.noteGone(note.id);
    return row;
  }

  // ---------------------------------------------------------------- trash

  trashRow(id: string): TrashRow | undefined {
    return this.db.prepare('SELECT * FROM trash WHERE id = ?').get(id) as TrashRow | undefined;
  }

  /** Trash the user can see: everything in their own space, plus what they deleted from shared notebooks. */
  trashFor(userId: number): TrashRow[] {
    const rows = this.db
      .prepare('SELECT * FROM trash WHERE space_id = ? OR trashed_by = ? ORDER BY trashed_ms DESC')
      .all(userId, userId) as TrashRow[];
    return rows.filter((t) => t.space_id === userId || this.accessFor(userId, t.space_id, parentRel(t.original_path)) !== null);
  }

  private canManageTrash(userId: number, t: TrashRow): boolean {
    if (t.space_id === userId) return true;
    if (t.trashed_by !== userId) return false;
    const a = this.accessFor(userId, t.space_id, parentRel(t.original_path));
    return a === 'write' || a === 'owner';
  }

  async restoreTrash(userId: number, trashId: string): Promise<{ kind: 'note' | 'folder'; id: string }> {
    const t = this.trashRow(trashId);
    if (!t || !this.canManageTrash(userId, t)) throw new HttpError(404, 'Not in the trash');
    return this.withSpace(t.space_id, async () => {
      const root = this.spaceRoot(t.space_id);
      const dir = path.join(root, TRASH_DIR, t.id);
      const parentPath = parentRel(t.original_path);
      const parentAbs = resolveIn(root, parentPath);
      await fsp.mkdir(parentAbs, { recursive: true });
      const parent = this.ensureFolderPath(t.space_id, parentPath);
      let result: { kind: 'note' | 'folder'; id: string };
      if (t.kind === 'note') {
        const note = t.note_id ? this.note(t.note_id) : undefined;
        const srcName = baseRel(t.original_path);
        const base = srcName.replace(/\.md$/i, '');
        const fileName = uniqueName(base, '.md', (c) => existsSync(path.join(parentAbs, c)) || !!this.noteByPath(t.space_id, joinRel(parentPath, c)));
        await fsp.rename(path.join(dir, srcName), path.join(parentAbs, fileName));
        const rel = joinRel(parentPath, fileName);
        const text = (await readText(path.join(parentAbs, fileName))) ?? '';
        const st = await fsp.lstat(path.join(parentAbs, fileName));
        let row: NoteRow;
        if (note) {
          this.db
            .prepare('UPDATE notes SET deleted = 0, trash_id = NULL, space_id = ?, folder_id = ?, path = ?, title = ?, rev = ? WHERE id = ?')
            .run(t.space_id, parent.id, rel, fileName.slice(0, -3), nextRev(this.db), note.id);
          row = this.indexContent(this.note(note.id)!, text, { size: st.size, mtimeMs: st.mtimeMs });
        } else {
          row = this.registerNoteFromDisk(t.space_id, rel, text, { size: st.size, mtimeMs: st.mtimeMs });
        }
        result = { kind: 'note', id: row.id };
      } else {
        const dirName = uniqueName(t.title, '', (c) => existsSync(path.join(parentAbs, c)) || !!this.folderByPath(t.space_id, joinRel(parentPath, c)));
        await fsp.rename(path.join(dir, t.title), path.join(parentAbs, dirName));
        const newPrefix = joinRel(parentPath, dirName);
        const oldPrefix = t.original_path;
        const rev = nextRev(this.db);
        const folders = this.db.prepare('SELECT * FROM folders WHERE trash_id = ?').all(t.id) as FolderRow[];
        const notes = this.db.prepare(`SELECT ${NOTE_COLS} FROM notes WHERE trash_id = ?`).all(t.id) as NoteRow[];
        const grantees = new Set<number>();
        this.db.transaction(() => {
          for (const f of folders) {
            const p = f.path === oldPrefix ? newPrefix : newPrefix + f.path.slice(oldPrefix.length);
            const isRoot = f.path === oldPrefix;
            this.db
              .prepare('UPDATE folders SET deleted = 0, trash_id = NULL, path = ?, name = ?, parent_id = ?, rev = ? WHERE id = ?')
              .run(p, isRoot ? dirName : f.name, isRoot ? parent.id : f.parent_id, rev, f.id);
            for (const s of this.db.prepare('SELECT user_id FROM shares WHERE folder_id = ?').all(f.id) as Array<{ user_id: number }>)
              grantees.add(s.user_id);
          }
          for (const n of notes) {
            const p = newPrefix + n.path.slice(oldPrefix.length);
            this.db.prepare('UPDATE notes SET deleted = 0, trash_id = NULL, path = ?, rev = ? WHERE id = ?').run(p, rev, n.id);
          }
        })();
        for (const n of notes) {
          const row = this.note(n.id)!;
          const text = await this.readNote(row);
          if (text !== null) this.indexContent(row, text);
        }
        if (grantees.size) this.bumpEpoch([...grantees]);
        result = { kind: 'folder', id: t.folder_id ?? folders.find((f) => f.path === oldPrefix)?.id ?? '' };
      }
      await fsp.rm(dir, { recursive: true, force: true });
      this.db.prepare('DELETE FROM trash WHERE id = ?').run(t.id);
      this.hooks.spaceChanged(t.space_id);
      return result;
    });
  }

  async purgeTrash(userId: number | null, trashId: string): Promise<void> {
    const t = this.trashRow(trashId);
    if (!t || (userId !== null && !this.canManageTrash(userId, t))) throw new HttpError(404, 'Not in the trash');
    await this.withSpace(t.space_id, async () => {
      const root = this.spaceRoot(t.space_id);
      await fsp.rm(path.join(root, TRASH_DIR, t.id), { recursive: true, force: true });
      this.db.transaction(() => {
        const ids = (this.db.prepare('SELECT id FROM notes WHERE trash_id = ?').all(t.id) as Array<{ id: string }>).map((r) => r.id);
        for (const id of ids) {
          this.db.prepare('DELETE FROM ydocs WHERE note_id = ?').run(id);
          this.db.prepare('DELETE FROM history WHERE note_id = ?').run(id);
        }
        this.db.prepare('UPDATE notes SET trash_id = NULL WHERE trash_id = ?').run(t.id);
        const fids = (this.db.prepare('SELECT id FROM folders WHERE trash_id = ?').all(t.id) as Array<{ id: string }>).map((r) => r.id);
        for (const id of fids) this.db.prepare('DELETE FROM shares WHERE folder_id = ?').run(id);
        this.db.prepare('UPDATE folders SET trash_id = NULL WHERE trash_id = ?').run(t.id);
        this.db.prepare('DELETE FROM trash WHERE id = ?').run(t.id);
      })();
    });
  }

  async purgeExpiredTrash(maxAgeMs: number): Promise<number> {
    const rows = this.db.prepare('SELECT id FROM trash WHERE trashed_ms < ?').all(Date.now() - maxAgeMs) as Array<{ id: string }>;
    for (const r of rows) await this.purgeTrash(null, r.id).catch(() => undefined);
    return rows.length;
  }

  /** Text of a trashed note, for previewing before restoring. */
  async trashedNoteText(userId: number, trashId: string): Promise<string | null> {
    const t = this.trashRow(trashId);
    if (!t || t.kind !== 'note' || !this.canManageTrash(userId, t)) return null;
    return readText(path.join(this.spaceRoot(t.space_id), TRASH_DIR, t.id, baseRel(t.original_path)));
  }

  // ---------------------------------------------------------------- sharing

  sharesOf(folderId: string): Array<{ userId: number; permission: 'read' | 'write' }> {
    return this.db.prepare('SELECT user_id AS userId, permission FROM shares WHERE folder_id = ? ORDER BY id').all(folderId) as Array<{
      userId: number;
      permission: 'read' | 'write';
    }>;
  }

  setShare(ownerId: number, folderId: string, userId: number, permission: 'read' | 'write' | null): void {
    const { folder } = this.requireFolder(ownerId, folderId, 'owner');
    if (userId === folder.space_id) throw new HttpError(400, 'You already own this notebook');
    const target = this.user(userId);
    if (!target || target.disabled) throw new HttpError(404, 'No such person');
    if (permission) {
      this.db
        .prepare(
          `INSERT INTO shares (folder_id, user_id, permission, created_ms, created_by) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(folder_id, user_id) DO UPDATE SET permission = excluded.permission`,
        )
        .run(folder.id, userId, permission, Date.now(), ownerId);
    } else {
      this.db.prepare('DELETE FROM shares WHERE folder_id = ? AND user_id = ?').run(folder.id, userId);
    }
    // Make the change visible to both sides' sync cursors.
    this.db.prepare('UPDATE folders SET rev = ? WHERE id = ?').run(nextRev(this.db), folder.id);
    this.bumpEpoch([userId]);
    this.hooks.accessRevoked(userId, folder.space_id);
    this.hooks.spaceChanged(folder.space_id);
  }

  bumpEpoch(userIds: number[]): void {
    const stmt = this.db.prepare('UPDATE users SET access_epoch = access_epoch + 1 WHERE id = ?');
    for (const id of userIds) stmt.run(id);
    this.hooks.accessChanged(userIds);
  }

  // ---------------------------------------------------------------- attachments

  async saveAttachment(userId: number, noteId: string, fileName: string, data: Readable | Buffer): Promise<{ url: string; path: string; name: string }> {
    const { note } = this.requireNote(userId, noteId, 'write');
    return this.withSpace(note.space_id, async () => {
      const cur = this.note(note.id)!;
      const root = this.spaceRoot(cur.space_id);
      const folderRel = parentRel(cur.path);
      const dir = path.join(resolveIn(root, folderRel), ATTACHMENTS_DIR);
      await fsp.mkdir(dir, { recursive: true });
      const safe = safeAttachmentName(fileName);
      const ext = path.extname(safe);
      const name = uniqueName(safe.slice(0, safe.length - ext.length), ext, (c) => existsSync(path.join(dir, c)));
      const tmp = path.join(dir, `.${name}.${newId()}.tmp`);
      try {
        if (Buffer.isBuffer(data)) await fsp.writeFile(tmp, data);
        else await pipeline(data, fs.createWriteStream(tmp));
        if (!Buffer.isBuffer(data) && (data as Readable & { truncated?: boolean }).truncated) throw new HttpError(413, 'That file is too large');
        await fsp.rename(tmp, path.join(dir, name));
      } catch (err) {
        await fsp.rm(tmp, { force: true });
        throw err;
      }
      const rel = joinRel(folderRel, ATTACHMENTS_DIR, name);
      return { url: relativeUrl(cur.path, rel), path: rel, name };
    });
  }

  /** What each note's text points at, kept until the text (or where the note is) changes. */
  private fileRefs = new Map<string, { key: string; files: Array<{ spaceId: number; path: string }> }>();

  /**
   * Every picture and file in the notes this person can see, with its size and tag, so an app can
   * keep them all for offline and tell which of its copies are out of date. Only files that exist
   * and that fileAccess would serve them.
   */
  async filesFor(userId: number): Promise<Array<{ spaceId: number; path: string; size: number; etag: string }>> {
    const pause = () => new Promise<void>((r) => setImmediate(r));
    const rows = this.db.prepare('SELECT id, rowid AS rid, hash FROM notes WHERE deleted = 0').all() as Array<{ id: string; rid: number; hash: string }>;
    const live = new Map(rows.map((r) => [r.id, r]));
    for (const id of this.fileRefs.keys()) if (!live.has(id)) this.fileRefs.delete(id);
    const body = this.db.prepare('SELECT body FROM notes_fts WHERE rowid = ?');

    const wanted = new Map<string, { spaceId: number; path: string }>();
    let read = 0;
    for (const n of this.syncFor(userId, 0, 0).notes) {
      const row = live.get(n.id);
      if (!row) continue;
      const key = `${n.spaceId}/${n.path}\n${row.hash}`;
      let refs = this.fileRefs.get(n.id);
      if (refs?.key !== key) {
        const text = (body.get(row.rid) as { body: string } | undefined)?.body ?? '';
        refs = { key, files: fileTargets(text, n.spaceId, n.path) };
        this.fileRefs.set(n.id, refs);
        // The first time reads every note: let other requests in between.
        read += text.length;
        if (read > 500_000) {
          read = 0;
          await pause();
        }
      }
      for (const f of refs.files) wanted.set(`${f.spaceId}/${f.path}`, f);
    }

    const out: Array<{ spaceId: number; path: string; size: number; etag: string }> = [];
    const all = [...wanted.values()];
    for (let i = 0; i < all.length; i += 64) {
      const found = await Promise.all(
        all.slice(i, i + 64).map(async (f) => {
          if (!this.user(f.spaceId) || !this.fileAccess(userId, f.spaceId, f.path)) return null;
          try {
            const st = await fsp.lstat(resolveIn(this.spaceRoot(f.spaceId), f.path));
            return st.isFile() ? { ...f, size: st.size, etag: fileEtag(st) } : null;
          } catch {
            return null; // a link to nothing
          }
        }),
      );
      for (const f of found) if (f) out.push(f);
    }
    return out;
  }

  // ---------------------------------------------------------------- sync

  syncFor(userId: number, since: number, epoch: number) {
    const me = this.user(userId);
    if (!me) throw new HttpError(401, 'Signed out');
    const cursor = currentRev(this.db);
    const full = since <= 0 || epoch !== me.access_epoch || since > cursor;

    const incoming = this.db
      .prepare(
        `SELECT s.folder_id AS folderId, s.permission AS permission, f.space_id AS spaceId, f.path AS path
         FROM shares s JOIN folders f ON f.id = s.folder_id
         WHERE s.user_id = ? AND f.deleted = 0`,
      )
      .all(userId) as Array<{ folderId: string; permission: 'read' | 'write'; spaceId: number; path: string }>;

    const prefixes = new Map<number, Array<{ path: string; permission: 'read' | 'write' }>>();
    for (const s of incoming) {
      if (s.spaceId === userId) continue;
      const list = prefixes.get(s.spaceId) ?? [];
      list.push({ path: s.path, permission: s.permission });
      prefixes.set(s.spaceId, list);
    }
    const accessOf = (spaceId: number, p: string): Access | null => {
      if (spaceId === userId) return 'owner';
      let best: Access | null = null;
      for (const s of prefixes.get(spaceId) ?? []) {
        if (s.path === '' || p === s.path || p.startsWith(`${s.path}/`)) if (!best || RANK[s.permission] > RANK[best]) best = s.permission;
      }
      return best;
    };
    const spaceIds = [userId, ...prefixes.keys()];
    const placeholders = spaceIds.map(() => '?').join(',');

    const folderRows = (
      full
        ? this.db.prepare(`SELECT * FROM folders WHERE deleted = 0 AND space_id IN (${placeholders})`).all(...spaceIds)
        : this.db.prepare(`SELECT * FROM folders WHERE rev > ? AND space_id IN (${placeholders})`).all(since, ...spaceIds)
    ) as FolderRow[];
    const folderAccess = new Map<string, Access>();
    const folders: FolderDTO[] = [];
    const removedFolders: string[] = [];
    for (const f of folderRows) {
      const a = f.deleted ? null : accessOf(f.space_id, f.path);
      if (a) {
        folderAccess.set(f.id, a);
        folders.push(this.folderDTO(f, a));
      } else removedFolders.push(f.id);
    }

    const noteRows = (
      full
        ? this.db.prepare(`SELECT ${NOTE_COLS} FROM notes WHERE deleted = 0 AND space_id IN (${placeholders})`).all(...spaceIds)
        : this.db.prepare(`SELECT ${NOTE_COLS} FROM notes WHERE rev > ? AND space_id IN (${placeholders})`).all(since, ...spaceIds)
    ) as NoteRow[];
    const notes: NoteDTO[] = [];
    const removedNotes: string[] = [];
    for (const n of noteRows) {
      let a: Access | null = null;
      if (!n.deleted) {
        a = folderAccess.get(n.folder_id) ?? null;
        if (!a) {
          const f = this.folder(n.folder_id);
          a = f && !f.deleted ? accessOf(f.space_id, f.path) : null;
        }
      }
      if (a) notes.push(this.noteDTO(n, a));
      else removedNotes.push(n.id);
    }

    const sharesOut = this.db
      .prepare(
        `SELECT s.folder_id AS folderId, s.user_id AS userId, s.permission AS permission
         FROM shares s JOIN folders f ON f.id = s.folder_id WHERE f.space_id = ? AND f.deleted = 0`,
      )
      .all(userId);

    const people = this.db
      .prepare('SELECT id, username, display_name AS displayName, color FROM users WHERE disabled = 0 OR id IN (' + placeholders + ') ORDER BY display_name')
      .all(...spaceIds);

    return {
      cursor,
      epoch: me.access_epoch,
      full,
      folders,
      notes,
      removedFolders,
      removedNotes,
      sharesOut,
      sharesIn: incoming.filter((s) => s.spaceId !== userId).map((s) => ({ folderId: s.folderId, spaceId: s.spaceId, permission: s.permission })),
      people,
    };
  }
}

function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

async function writeTrashInfo(dir: string, info: Record<string, unknown>): Promise<void> {
  await writeFileAtomic(path.join(dir, 'trash.json'), `${JSON.stringify({ ...info, trashedAt: new Date().toISOString() }, null, 2)}\n`);
}

async function moveFile(src: string, dest: string): Promise<void> {
  try {
    await fsp.rename(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    await fsp.copyFile(src, dest);
    await fsp.rm(src, { force: true });
  }
}
