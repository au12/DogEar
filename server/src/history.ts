import zlib from 'node:zlib';
import type { DB } from './db.js';

/** A new snapshot is kept at most this often while a note is being edited. */
export const SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;
const MAX_PER_NOTE = 150;

export interface HistoryEntry {
  id: number;
  noteId: string;
  createdMs: number;
  takenMs: number;
  authors: number[];
  reason: string;
  title: string;
  size: number;
}

interface Row {
  id: number;
  note_id: string;
  created_ms: number;
  taken_ms: number;
  authors: string;
  reason: string;
  title: string;
  size: number;
  content: Buffer;
}

function toEntry(r: Omit<Row, 'content'>): HistoryEntry {
  let authors: number[] = [];
  try {
    authors = JSON.parse(r.authors);
  } catch {
    /* ignore */
  }
  return { id: r.id, noteId: r.note_id, createdMs: r.created_ms, takenMs: r.taken_ms, authors, reason: r.reason, title: r.title, size: r.size };
}

export class History {
  constructor(private db: DB) {}

  latest(noteId: string): { takenMs: number; text: string } | null {
    const r = this.db.prepare('SELECT taken_ms, content FROM history WHERE note_id = ? ORDER BY id DESC LIMIT 1').get(noteId) as
      | { taken_ms: number; content: Buffer }
      | undefined;
    if (!r) return null;
    return { takenMs: r.taken_ms, text: zlib.gunzipSync(r.content).toString('utf8') };
  }

  /**
   * Keeps a version of a note. `createdMs` is when that version was written,
   * `author` who wrote it (null for edits made outside DogEar).
   */
  snapshot(noteId: string, text: string, opts: { title: string; createdMs: number; author: number | null; reason: string; force?: boolean }): boolean {
    const last = this.latest(noteId);
    if (last && last.text === text) return false;
    if (!opts.force && last && Date.now() - last.takenMs < SNAPSHOT_INTERVAL_MS) return false;
    this.db
      .prepare(
        `INSERT INTO history (note_id, created_ms, taken_ms, authors, reason, title, size, content)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        noteId,
        opts.createdMs,
        Date.now(),
        JSON.stringify(opts.author === null ? [] : [opts.author]),
        opts.reason,
        opts.title,
        Buffer.byteLength(text),
        zlib.gzipSync(text),
      );
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM history WHERE note_id = ?').get(noteId) as { n: number }).n;
    if (count > MAX_PER_NOTE) {
      this.db
        .prepare('DELETE FROM history WHERE id IN (SELECT id FROM history WHERE note_id = ? ORDER BY id ASC LIMIT ?)')
        .run(noteId, count - MAX_PER_NOTE);
    }
    return true;
  }

  list(noteId: string): HistoryEntry[] {
    const rows = this.db
      .prepare('SELECT id, note_id, created_ms, taken_ms, authors, reason, title, size FROM history WHERE note_id = ? ORDER BY id DESC')
      .all(noteId) as Array<Omit<Row, 'content'>>;
    return rows.map(toEntry);
  }

  get(id: number): (HistoryEntry & { text: string }) | null {
    const r = this.db.prepare('SELECT * FROM history WHERE id = ?').get(id) as Row | undefined;
    if (!r) return null;
    return { ...toEntry(r), text: zlib.gunzipSync(r.content).toString('utf8') };
  }
}
