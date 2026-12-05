import { constants as fsConstants } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type { Store, NoteRow } from './store.js';
import type { Collab } from './collab.js';
import { contentHash } from './util.js';
import { existsSync, isAssetDirName, isIgnoredName, isNoteFile, readText, resolveIn, type WalkEntry, walkSpace } from './fsutil.js';
import { importJoplin, isJoplinItemFile, JEX_RE, JOPLIN_ITEM_RE } from './joplin.js';
import { audit } from './auth.js';
import { baseRel, parentRel } from './util.js';

type Log = { info: (o: unknown, m?: string) => void; warn: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void };

interface PendingUnlink {
  timer: NodeJS.Timeout;
  noteId: string;
  spaceId: number;
  rel: string;
  hash: string;
}

const UNLINK_GRACE_MS = 2000;
/** Joplin data being copied in is converted once no more has arrived for this long. */
const JOPLIN_QUIET_MS = 8000;
const SCAN_BATCH = 64;

/**
 * Keeps the index in step with the notes folder: a full scan at start-up and on a
 * timer, plus a file watcher for changes made outside DogEar (SMB, Obsidian, sync tools).
 */
export class Indexer {
  private watcher?: FSWatcher;
  private pending = new Map<string, PendingUnlink>();
  private timer?: NodeJS.Timeout;
  private scanning = false;
  private joplinTimers = new Map<number, NodeJS.Timeout>();
  private joplinSeen = new Map<number, number>();
  private joplinQuietMs: number;

  constructor(
    private store: Store,
    private collab: Collab,
    private notesDir: string,
    private log: Log,
    opts: { joplinQuietMs?: number } = {},
  ) {
    this.joplinQuietMs = opts.joplinQuietMs ?? JOPLIN_QUIET_MS;
  }

  private spaceByName(name: string): number | null {
    const row = this.store.db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number } | undefined;
    return row?.id ?? null;
  }

  // ---------------------------------------------------------------- full scans

  async scanAll(): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    try {
      for (const u of this.store.users()) await this.scanSpace(u.id);
    } finally {
      this.scanning = false;
    }
  }

  async scanSpace(spaceId: number): Promise<{ added: number; changed: number; removed: number }> {
    const stats = { added: 0, changed: 0, removed: 0 };
    await this.store.ensureSpace(spaceId);
    await this.store.withSpace(spaceId, async () => {
      const root = this.store.spaceRoot(spaceId);
      let entries = await walkSpace(root);
      if (await this.convertJoplin(spaceId, root, entries)) entries = await walkSpace(root);
      // Joplin's own files never show up as notes, not even while they're still being copied in.
      const arriving = this.joplinArriving(spaceId);
      const seenDirs = new Set<string>(['']);
      const seenNotes = new Map<string, { size: number; mtimeMs: number }>();
      for (const e of entries) {
        if (e.kind === 'dir') {
          seenDirs.add(e.rel);
          this.store.ensureFolderPath(spaceId, e.rel);
        } else if (e.kind === 'note' && !(arriving && JOPLIN_ITEM_RE.test(baseRel(e.rel)))) {
          seenNotes.set(e.rel, { size: e.size, mtimeMs: e.mtimeMs });
        }
      }

      const db = this.store.db;
      const live = db.prepare('SELECT rowid, * FROM notes WHERE space_id = ? AND deleted = 0').all(spaceId) as NoteRow[];
      const byPath = new Map(live.map((n) => [n.path, n]));
      // Notes whose files are gone: maybe moved (same content elsewhere), else deleted.
      const missingByHash = new Map<string, NoteRow[]>();
      for (const n of live) {
        if (seenNotes.has(n.path)) continue;
        if (existsSync(resolveIn(root, n.path))) continue;
        const list = missingByHash.get(n.hash) ?? [];
        list.push(n);
        missingByHash.set(n.hash, list);
      }

      const todo: Array<[string, { size: number; mtimeMs: number }]> = [];
      for (const [rel, st] of seenNotes) {
        const row = byPath.get(rel);
        if (!(row && row.size === st.size && row.mtime_ms === st.mtimeMs)) todo.push([rel, st]);
      }
      // Read a batch of files at once, then index the batch in one transaction. A first import
      // of thousands of notes otherwise spends most of its time waiting on the disk and on commits.
      for (let i = 0; i < todo.length; i += SCAN_BATCH) {
        const batch = await Promise.all(
          todo.slice(i, i + SCAN_BATCH).map(async ([rel, st]) => {
            const abs = resolveIn(root, rel);
            const text = await readText(abs);
            const born = text !== null && !byPath.has(rel) ? await birthtime(abs) : undefined;
            return { rel, st, text, born };
          }),
        );
        db.transaction(() => {
          for (const { rel, st, text, born } of batch) {
            if (text === null) continue;
            const row = byPath.get(rel);
            const hash = contentHash(text);
            if (row) {
              if (hash === row.hash) {
                db.prepare('UPDATE notes SET size = ?, mtime_ms = ? WHERE id = ?').run(st.size, st.mtimeMs, row.id);
              } else {
                this.collab.onExternalChange(row, text);
                this.store.updateFromDisk(row, text, st);
                stats.changed++;
              }
              continue;
            }
            const moved = missingByHash.get(hash)?.shift();
            if (moved) {
              const relocated = this.store.relocateFromDisk(moved, rel);
              this.store.indexContent(relocated, text, st);
            } else {
              this.store.registerNoteFromDisk(spaceId, rel, text, st, born);
              stats.added++;
            }
          }
        })();
      }

      for (const list of missingByHash.values()) {
        for (const n of list) {
          await this.store.recordExternalDeletion(n);
          stats.removed++;
        }
      }

      const folders = db.prepare('SELECT * FROM folders WHERE space_id = ? AND deleted = 0').all(spaceId) as Array<{ id: string; path: string }>;
      for (const f of folders) {
        if (f.path === '' || seenDirs.has(f.path)) continue;
        if (existsSync(resolveIn(root, f.path))) continue;
        const row = this.store.folder(f.id);
        if (row && !row.deleted) this.store.markFolderGone(row);
      }
    });
    if (stats.added || stats.changed || stats.removed) this.store.hooks.spaceChanged(spaceId);
    return stats;
  }

  // ---------------------------------------------------------------- Joplin data

  private joplinArriving(spaceId: number): boolean {
    const t = this.joplinSeen.get(spaceId);
    return t !== undefined && Date.now() - t < this.joplinQuietMs;
  }

  /** Joplin data is arriving: convert it once the copying has stopped. */
  private scheduleJoplin(spaceId: number): void {
    this.joplinSeen.set(spaceId, Date.now());
    const prev = this.joplinTimers.get(spaceId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.joplinTimers.delete(spaceId);
      void this.scanSpace(spaceId).catch((err) => this.log.warn({ err }, 'dogear: converting Joplin data failed'));
    }, this.joplinQuietMs + 100);
    timer.unref();
    this.joplinTimers.set(spaceId, timer);
  }

  /** Converts Joplin's own files (a copied sync folder, an unpacked or .jex export). Caller holds the lock. */
  private async convertJoplin(spaceId: number, root: string, entries: WalkEntry[]): Promise<boolean> {
    if (this.joplinArriving(spaceId)) return false;
    const jex = entries.filter((e) => e.kind === 'jex').map((e) => e.rel);
    const dirs = [...new Set(entries.filter((e) => e.kind === 'note' && JOPLIN_ITEM_RE.test(baseRel(e.rel))).map((e) => parentRel(e.rel)))];
    if (!jex.length && !dirs.length) return false;
    const who = this.store.user(spaceId)?.username ?? String(spaceId);
    let result;
    try {
      result = await importJoplin(root, dirs, jex, { quietMs: this.joplinQuietMs });
    } catch (err) {
      console.warn(`dogear: converting Joplin data in ${who}'s folder stopped: ${(err as Error).message}. It will be tried again at the next scan.`);
      return true;
    }
    if (!result) return false;
    // Still being copied in: come back once it has settled.
    if (result.waiting) this.scheduleJoplin(spaceId);
    for (const p of result.problems) console.warn(`dogear: Joplin import for ${who}: ${p}. It was moved to ${who}/${result.archive}/unreadable.`);
    const s = result.stats;
    for (const rel of result.consumed) {
      const row = this.store.noteByPath(spaceId, rel);
      if (row) this.store.forgetNote(row);
    }
    const parts = [`${s.notes} note${s.notes === 1 ? '' : 's'}`, `${s.notebooks} notebook${s.notebooks === 1 ? '' : 's'}`, `${s.attachments} attachment${s.attachments === 1 ? '' : 's'}`];
    if (s.notes || s.notebooks || s.attachments) {
      console.log(`dogear: converted Joplin data in ${who}'s folder: ${parts.join(', ')}. The original files are in ${who}/${result.archive}.`);
    } else if (s.repeated) {
      console.log(`dogear: the Joplin data in ${who}'s folder had already been converted; nothing new in it. The files are in ${who}/${result.archive}.`);
      return true;
    } else return result.consumed.length > 0 || result.problems.length > 0;
    if (s.encrypted)
      console.warn(
        `dogear: ${s.encrypted} Joplin note${s.encrypted === 1 ? ' is' : 's are'} end-to-end encrypted and can't be read. In Joplin, use File > Export all > MD - Markdown + Front Matter instead.`,
      );
    if (s.missing) console.warn(`dogear: ${s.missing} Joplin attachment${s.missing === 1 ? "'s file was" : "s' files were"} missing or encrypted and were skipped.`);
    if (s.trashed) console.log(`dogear: skipped ${s.trashed} note${s.trashed === 1 ? '' : 's'} that were in Joplin's trash.`);
    audit(this.store.db, 'import.joplin', { userId: spaceId, username: who, detail: parts.join(', ') });
    return true;
  }

  /** Folders in the notes folder DogEar can't write to (where notes can't be edited or added). */
  async unwritableFolders(): Promise<string[]> {
    const out: string[] = [];
    for (const u of this.store.users()) {
      const root = this.store.spaceRoot(u.id);
      const dirs = ['', ...(await walkSpace(root)).filter((e) => e.kind === 'dir').map((e) => e.rel)];
      for (const rel of dirs) {
        const abs = rel ? resolveIn(root, rel) : root;
        try {
          await fsp.access(abs, fsConstants.W_OK);
        } catch {
          out.push(path.posix.join(u.username, rel.split(path.sep).join('/')));
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- watching

  start(opts: { polling: boolean; rescanMinutes: number }): void {
    const root = this.notesDir;
    this.watcher = chokidar.watch(root, {
      ignoreInitial: true,
      followSymlinks: false,
      usePolling: opts.polling,
      interval: 2000,
      binaryInterval: 5000,
      depth: 34,
      awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 },
      ignored: (p: string, st?: { isFile(): boolean; isDirectory(): boolean }) => {
        const rel = path.relative(root, p);
        if (!rel || rel.startsWith('..')) return false;
        const parts = rel.split(path.sep);
        for (const part of parts) if (isIgnoredName(part) || isAssetDirName(part)) return true;
        const last = parts[parts.length - 1];
        if (st?.isFile() && !isNoteFile(last) && !JEX_RE.test(last)) return true;
        return false;
      },
    });
    const on = (kind: 'file' | 'unlink' | 'dir' | 'unlinkDir') => (p: string) => {
      void this.handle(kind, p).catch((err) => this.log.warn({ err, path: p }, 'dogear: watcher event failed'));
    };
    this.watcher
      .on('add', on('file'))
      .on('change', on('file'))
      .on('unlink', on('unlink'))
      .on('addDir', on('dir'))
      .on('unlinkDir', on('unlinkDir'))
      .on('error', (err) => this.log.warn({ err }, 'dogear: file watcher error'));
    if (opts.rescanMinutes > 0) {
      this.timer = setInterval(() => {
        void this.scanAll().catch((err) => this.log.warn({ err }, 'dogear: periodic scan failed'));
      }, opts.rescanMinutes * 60_000);
      this.timer.unref();
    }
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    for (const t of this.joplinTimers.values()) clearTimeout(t);
    this.joplinTimers.clear();
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
    await this.watcher?.close();
  }

  private locate(abs: string): { spaceId: number; rel: string } | null {
    const rel = path.relative(this.notesDir, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const parts = rel.split(path.sep);
    const spaceId = this.spaceByName(parts[0]);
    if (spaceId === null) return null;
    return { spaceId, rel: parts.slice(1).join('/') };
  }

  private async handle(kind: 'file' | 'unlink' | 'dir' | 'unlinkDir', abs: string): Promise<void> {
    const loc = this.locate(abs);
    if (!loc || loc.rel === '') return;
    const { spaceId, rel } = loc;
    if (kind === 'file') return this.onFile(spaceId, rel, abs);
    if (kind === 'unlink') return this.onUnlink(spaceId, rel);
    if (kind === 'dir') {
      await this.store.withSpace(spaceId, () => {
        if (!this.store.folderByPath(spaceId, rel)) {
          this.store.ensureFolderPath(spaceId, rel);
          this.store.hooks.spaceChanged(spaceId);
        }
      });
      return;
    }
    setTimeout(() => {
      void this.store
        .withSpace(spaceId, () => {
          const f = this.store.folderByPath(spaceId, rel);
          if (f && !existsSync(abs)) {
            this.store.markFolderGone(f);
            this.store.hooks.spaceChanged(spaceId);
          }
        })
        .catch(() => undefined);
    }, UNLINK_GRACE_MS + 500).unref();
  }

  private async onFile(spaceId: number, rel: string, abs: string): Promise<void> {
    const name = path.basename(rel);
    if (JEX_RE.test(name)) return this.scheduleJoplin(spaceId);
    if (!isNoteFile(name)) return;
    if (JOPLIN_ITEM_RE.test(name) && (this.joplinArriving(spaceId) || (await isJoplinItemFile(abs)))) return this.scheduleJoplin(spaceId);
    await this.store.withSpace(spaceId, async () => {
      let st;
      try {
        st = await fsp.lstat(abs);
      } catch {
        return;
      }
      if (!st.isFile()) return;
      const text = await readText(abs);
      if (text === null) return;
      const hash = contentHash(text);
      const stat = { size: st.size, mtimeMs: Math.floor(st.mtimeMs) };
      const row = this.store.noteByPath(spaceId, rel);
      if (row) {
        if (hash === row.hash) {
          if (row.size !== stat.size || row.mtime_ms !== stat.mtimeMs)
            this.store.db.prepare('UPDATE notes SET size = ?, mtime_ms = ? WHERE id = ?').run(stat.size, stat.mtimeMs, row.id);
          return;
        }
        this.collab.onExternalChange(row, text);
        this.store.updateFromDisk(row, text, stat);
        this.store.hooks.spaceChanged(spaceId);
        return;
      }
      // A file that just disappeared with the same content: it was moved or renamed.
      for (const [key, p] of this.pending) {
        if (p.spaceId === spaceId && p.hash === hash) {
          clearTimeout(p.timer);
          this.pending.delete(key);
          const moved = this.store.note(p.noteId);
          if (moved && !moved.deleted) {
            const relocated = this.store.relocateFromDisk(moved, rel);
            this.store.indexContent(relocated, text, stat);
            this.store.hooks.spaceChanged(spaceId);
            return;
          }
        }
      }
      this.store.registerNoteFromDisk(spaceId, rel, text, stat, createdTime(st));
      this.store.hooks.spaceChanged(spaceId);
    });
  }

  private async onUnlink(spaceId: number, rel: string): Promise<void> {
    await this.store.withSpace(spaceId, () => {
      const row = this.store.noteByPath(spaceId, rel);
      if (!row) return; // DogEar moved or trashed it itself.
      const key = `${spaceId}:${rel}`;
      const prev = this.pending.get(key);
      if (prev) clearTimeout(prev.timer);
      const timer = setTimeout(() => {
        this.pending.delete(key);
        void this.store
          .withSpace(spaceId, async () => {
            const cur = this.store.note(row.id);
            if (!cur || cur.deleted || cur.path !== rel || cur.space_id !== spaceId) return;
            if (existsSync(resolveIn(this.store.spaceRoot(spaceId), rel))) return;
            await this.store.recordExternalDeletion(cur);
            this.store.hooks.spaceChanged(spaceId);
          })
          .catch((err) => this.log.warn({ err }, 'dogear: handling a deleted file failed'));
      }, UNLINK_GRACE_MS);
      timer.unref();
      this.pending.set(key, { timer, noteId: row.id, spaceId, rel, hash: row.hash });
    });
  }
}

/**
 * When a note was written. A copied file (an import, a restore from backup) is "born" when
 * it was copied but keeps its old modified time, so the earlier of the two is the better guess.
 */
function createdTime(st: { birthtimeMs: number; mtimeMs: number }): number {
  const born = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs;
  return Math.floor(Math.min(born, st.mtimeMs));
}

async function birthtime(abs: string): Promise<number | undefined> {
  try {
    return createdTime(await fsp.stat(abs));
  } catch {
    return undefined;
  }
}
