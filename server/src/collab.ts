import * as Y from 'yjs';
import { boundedDiff } from '../../shared/textdiff.js';
import { Hocuspocus } from '@hocuspocus/server';
import type { DB } from './db.js';
import type { NoteRow, Store } from './store.js';
import { History } from './history.js';
import { HttpError, contentHash } from './util.js';

export interface CollabContext {
  userId: number | null;
  sessionId?: string;
  csrf?: string;
  name?: string;
  color?: string;
  system?: boolean;
}

export const TEXT_FIELD = 'content';
const LOAD_ORIGIN = { source: 'local', skipStoreHooks: true };
const EXTERNAL_ORIGIN = { source: 'local' };

export const docName = (id: string) => `note:${id}`;

export function noteIdOf(name: string): string | null {
  const m = /^note:([A-Za-z0-9_-]{12,32})$/.exec(name);
  return m ? m[1] : null;
}

/**
 * Applies the smallest edit that turns the document's text into `next`, as long as that's quick
 * to work out (see boundedDiff: restoring an old version of a big note could hold the server up
 * for minutes).
 */
export function applyTextDiff(doc: Y.Doc, next: string, origin?: unknown): boolean {
  const ytext = doc.getText(TEXT_FIELD);
  const prev = ytext.toString();
  if (prev === next) return false;
  const parts = boundedDiff(prev, next);
  let pos = 0;
  doc.transact(() => {
    for (const [op, str] of parts) {
      if (op === 0) pos += str.length;
      else if (op === -1) ytext.delete(pos, str.length);
      else {
        ytext.insert(pos, str);
        pos += str.length;
      }
    }
  }, origin);
  return true;
}

export function textOfState(state: Uint8Array): string {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return doc.getText(TEXT_FIELD).toString();
  } finally {
    doc.destroy();
  }
}

function gone(): Error {
  return Object.assign(new HttpError(404, 'Note not found'), { reason: 'note-gone' });
}

export class Collab {
  readonly hocuspocus: Hocuspocus<CollabContext>;
  readonly history: History;
  private inflight = new Set<Promise<unknown>>();

  constructor(
    private store: Store,
    private db: DB,
    private log: { warn: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void },
    private canOpen: (ctx: CollabContext, noteId: string) => { readOnly: boolean },
  ) {
    this.history = new History(db);
    this.hocuspocus = new Hocuspocus<CollabContext>({
      name: 'dogear',
      quiet: true,
      timeout: 30_000,
      debounce: 1200,
      maxDebounce: 6000,
      unloadImmediately: true,
      onAuthenticate: async (data) => {
        const ctx = data.context;
        if (!ctx || ctx.userId == null) throw Object.assign(new Error('Unauthorized'), { reason: 'unauthorized' });
        if (!ctx.csrf || data.token !== ctx.csrf) throw Object.assign(new Error('Unauthorized'), { reason: 'unauthorized' });
        const id = noteIdOf(data.documentName);
        if (!id) throw Object.assign(new Error('Not found'), { reason: 'note-gone' });
        let readOnly: boolean;
        try {
          readOnly = this.canOpen(ctx, id).readOnly;
        } catch (err) {
          throw Object.assign(new Error('Forbidden'), { reason: (err as HttpError).statusCode === 403 ? 'forbidden' : 'note-gone' });
        }
        if (readOnly) data.connectionConfig.readOnly = true;
        return {};
      },
      onLoadDocument: async ({ document, documentName }) => {
        const id = noteIdOf(documentName);
        if (!id) throw gone();
        await this.load(id, document);
        return document;
      },
      onStoreDocument: async ({ document, documentName, lastContext }) => {
        const id = noteIdOf(documentName);
        if (!id) return;
        const p = this.store_(id, document, lastContext?.userId ?? null).catch((err) => {
          this.log.error({ err, noteId: id }, 'dogear: saving a note failed');
          throw err;
        });
        this.inflight.add(p);
        try {
          await p;
        } finally {
          this.inflight.delete(p);
        }
      },
      beforeHandleAwareness: async ({ states, context }) => {
        // People can't pretend to be someone else in presence.
        if (!context || context.userId == null) return;
        for (const state of states.values()) {
          if (state && typeof state === 'object') {
            state.user = { id: context.userId, name: context.name, color: context.color };
          }
        }
      },
    });
    store.hooks.editText = (id, mutate, reason) => this.editText(id, mutate, reason);
  }

  // ---------------------------------------------------------------- persistence

  private getState(noteId: string): { state: Buffer; text_hash: string } | undefined {
    return this.db.prepare('SELECT state, text_hash FROM ydocs WHERE note_id = ?').get(noteId) as
      | { state: Buffer; text_hash: string }
      | undefined;
  }

  private saveState(noteId: string, state: Uint8Array, textHash: string): void {
    this.db
      .prepare(
        `INSERT INTO ydocs (note_id, state, text_hash, updated_ms) VALUES (?, ?, ?, ?)
         ON CONFLICT(note_id) DO UPDATE SET state = excluded.state, text_hash = excluded.text_hash, updated_ms = excluded.updated_ms`,
      )
      .run(noteId, Buffer.from(state), textHash, Date.now());
  }

  /** Runs `fn` holding the lock of the space the note currently lives in. */
  private async withNoteSpace<T>(noteId: string, fn: (note: NoteRow | undefined) => Promise<T>): Promise<T> {
    for (let i = 0; i < 5; i++) {
      const before = this.store.note(noteId);
      if (!before) return fn(undefined);
      const result = await this.store.withSpace(before.space_id, async () => {
        const now = this.store.note(noteId);
        if (now && now.space_id !== before.space_id) return { retry: true as const };
        return { retry: false as const, value: await fn(now) };
      });
      if (!result.retry) return result.value as T;
    }
    throw new Error('note keeps moving');
  }

  /**
   * Loads a note's document. The persisted Yjs state is always the state whose text
   * equals the file as it was last synced; if the file has changed since, the difference
   * is applied on top so history stays continuous for every client.
   */
  private async load(id: string, document: Y.Doc): Promise<void> {
    await this.withNoteSpace(id, async (note) => {
      if (!note || note.deleted) throw gone();
      const fileText = await this.store.readNote(note);
      const row = this.getState(id);
      if (row) Y.applyUpdate(document, row.state, LOAD_ORIGIN);
      const text = fileText ?? (row ? document.getText(TEXT_FIELD).toString() : (this.store.indexedText(note) ?? ''));
      const changed = applyTextDiff(document, text, LOAD_ORIGIN);
      if (!row || changed || row.text_hash !== contentHash(text)) this.saveState(id, Y.encodeStateAsUpdate(document), contentHash(text));
    });
  }

  private async store_(id: string, document: Y.Doc, byUser: number | null): Promise<void> {
    await this.withNoteSpace(id, async (found) => {
      if (!found || found.deleted) return;
      let note = found;
      const row = this.getState(id);
      const fileText = await this.store.readNote(note);
      if (fileText !== null && row && contentHash(fileText) !== row.text_hash) {
        // Edited on disk and not merged yet: merge it in before writing.
        this.mergeIntoLive(id, document, row.state, fileText);
        if (contentHash(fileText) !== note.hash) note = this.store.updateFromDisk(note, fileText, { size: Buffer.byteLength(fileText), mtimeMs: Date.now() });
      }
      const text = document.getText(TEXT_FIELD).toString();
      const hash = contentHash(text);
      if (hash !== note.hash || fileText === null) {
        if (fileText !== null && fileText !== text) {
          this.history.snapshot(id, fileText, { title: note.title, createdMs: note.updated_ms, author: note.updated_by, reason: 'edit' });
        }
        note = await this.store.commitTextLocked(note, text, byUser);
      }
      this.saveState(id, Y.encodeStateAsUpdate(document), hash);
    });
  }

  /** Three-way merge of a file edited on disk into a live document, using the persisted state as the base. */
  private mergeIntoLive(id: string, live: Y.Doc, baseState: Uint8Array, fileText: string): void {
    const base = new Y.Doc();
    try {
      Y.applyUpdate(base, baseState);
      const sv = Y.encodeStateVector(base);
      applyTextDiff(base, fileText);
      Y.applyUpdate(live, Y.encodeStateAsUpdate(base, sv), EXTERNAL_ORIGIN);
      this.saveState(id, Y.encodeStateAsUpdate(base), contentHash(fileText));
    } finally {
      base.destroy();
    }
  }

  liveDoc(noteId: string) {
    return this.hocuspocus.documents.get(docName(noteId));
  }

  /** A note's file changed on disk. Caller holds the space lock and re-indexes afterwards. */
  onExternalChange(note: NoteRow, fileText: string): void {
    const previous = this.store.indexedText(note);
    if (previous !== null && previous !== fileText) {
      this.history.snapshot(note.id, previous, { title: note.title, createdMs: note.updated_ms, author: note.updated_by, reason: 'external' });
    }
    const live = this.liveDoc(note.id);
    const row = this.getState(note.id);
    if (live && row && !live.isLoading) this.mergeIntoLive(note.id, live, row.state, fileText);
    // Not open anywhere: the next load applies the change on top of the saved state.
  }

  /** Persists the starting state of a note created offline, before its file exists. */
  seed(noteId: string, state: Uint8Array): string {
    const text = textOfState(state);
    if (!this.getState(noteId)) this.saveState(noteId, state, contentHash(text));
    return text;
  }

  hasState(noteId: string): boolean {
    return !!this.getState(noteId);
  }

  /** Edits a note through its document so anyone editing sees the change live. */
  async editText(noteId: string, mutate: (text: string) => string, _reason: string): Promise<boolean> {
    const note = this.store.note(noteId);
    if (!note || note.deleted) return false;
    const conn = await this.hocuspocus.openDirectConnection(docName(noteId), { userId: null, system: true });
    let changed = false;
    try {
      await conn.transact((doc) => {
        const cur = doc.getText(TEXT_FIELD).toString();
        const next = mutate(cur);
        if (next !== cur) changed = applyTextDiff(doc, next);
      });
    } finally {
      await conn.disconnect();
    }
    return changed;
  }

  /** Replaces a note's text with an older version, keeping the current one in history. */
  async restoreText(userId: number, noteId: string, text: string): Promise<void> {
    const note = this.store.note(noteId);
    if (!note || note.deleted) throw new HttpError(404, 'Note not found');
    const current = await this.currentText(noteId);
    if (current !== null) {
      this.history.snapshot(noteId, current, {
        title: note.title,
        createdMs: note.updated_ms,
        author: note.updated_by,
        reason: 'before-restore',
        force: true,
      });
    }
    const conn = await this.hocuspocus.openDirectConnection(docName(noteId), { userId });
    try {
      await conn.transact((doc) => {
        applyTextDiff(doc, text);
      });
    } finally {
      await conn.disconnect();
    }
  }

  /** The freshest text of a note: the live document if open, else the file. */
  async currentText(noteId: string): Promise<string | null> {
    const live = this.liveDoc(noteId);
    if (live && !live.isLoading) return live.getText(TEXT_FIELD).toString();
    const note = this.store.note(noteId);
    if (!note || note.deleted) return null;
    return this.store.readNote(note);
  }

  /**
   * Background sync for offline copies: applies each client's changes (if allowed) and
   * returns what the client is missing, relative to its state vector.
   */
  /**
   * Offline sync of note text. Each item sends what the device has (`update`) and what it
   * knows (`sv`), and gets back what it's missing. `full` asks for the whole state and the
   * current text instead (the Android app keeps whole states and doesn't merge them itself).
   */
  async ysync(userId: number, items: Array<{ id: string; sv?: string; update?: string; full?: boolean }>) {
    const out: Array<{ id: string; update?: string; rev?: number; text?: string; error?: string }> = [];
    for (const it of items.slice(0, 100)) {
      try {
        if (typeof it.id !== 'string') throw new HttpError(400, 'bad id');
        const { note, access } = this.store.requireNote(userId, it.id, 'read');
        const writable = access !== 'read';
        const full = it.full === true;
        const sv = it.sv && !full ? Buffer.from(it.sv, 'base64') : undefined;
        const update = it.update && writable ? Buffer.from(it.update, 'base64') : null;
        const row = this.getState(it.id);
        if (!update && row && row.text_hash === note.hash && !this.liveDoc(it.id)) {
          const tmp = new Y.Doc();
          try {
            Y.applyUpdate(tmp, row.state);
            out.push({
              id: it.id,
              update: Buffer.from(Y.encodeStateAsUpdate(tmp, sv)).toString('base64'),
              rev: note.rev,
              ...(full ? { text: tmp.getText(TEXT_FIELD).toString() } : {}),
            });
          } finally {
            tmp.destroy();
          }
          continue;
        }
        const conn = await this.hocuspocus.openDirectConnection(docName(it.id), { userId });
        let diffOut: Uint8Array;
        let text: string | undefined;
        try {
          if (update) await conn.transact((doc) => Y.applyUpdate(doc, update));
          diffOut = Y.encodeStateAsUpdate(conn.document!, sv);
          if (full) text = conn.document!.getText(TEXT_FIELD).toString();
        } finally {
          await conn.disconnect();
        }
        out.push({ id: it.id, update: Buffer.from(diffOut).toString('base64'), rev: this.store.note(it.id)?.rev, ...(full ? { text } : {}) });
      } catch (err) {
        const code = (err as HttpError).statusCode;
        out.push({ id: it.id, error: code === 404 ? 'gone' : code === 403 ? 'forbidden' : code === 400 ? 'bad-request' : 'error' });
        if (!code) this.log.warn({ err, noteId: it.id }, 'dogear: sync of a note failed');
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- live connection control

  closeNote(noteId: string, reason = 'note-gone'): void {
    const doc = this.liveDoc(noteId);
    if (!doc) return;
    for (const c of doc.getConnections()) c.close({ code: 4404, reason });
  }

  /** After a share changes, drop or downgrade live sessions that no longer match. */
  recheckAccess(userId: number): void {
    for (const doc of this.hocuspocus.documents.values()) {
      const id = noteIdOf(doc.name);
      if (!id) continue;
      for (const c of doc.getConnections()) {
        if (c.context?.userId !== userId) continue;
        let readOnly: boolean | null;
        try {
          readOnly = this.canOpen(c.context, id).readOnly;
        } catch {
          readOnly = null;
        }
        if (readOnly === null) c.close({ code: 4403, reason: 'access-revoked' });
        else if (readOnly !== c.readOnly) c.close({ code: 4409, reason: 'access-changed' });
      }
    }
  }

  async shutdown(): Promise<void> {
    this.hocuspocus.flushPendingStores();
    await new Promise((r) => setTimeout(r, 50));
    await Promise.allSettled([...this.inflight]);
    this.hocuspocus.closeConnections();
    await new Promise((r) => setTimeout(r, 200));
    await Promise.allSettled([...this.inflight]);
  }
}
