import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from './app.js';
import { requireUser } from './app.js';
import { audit } from './auth.js';
import { fileEtag, mimeFor, isInlineSafe, resolveIn } from './fsutil.js';
import { HttpError, ID_RE, clampStr } from './util.js';

function ftsQuery(raw: string): string | null {
  // Control characters (a NUL above all) make SQLite's full-text query fail outright.
  const input = raw.replace(/[\u0000-\u001f\u007f]/g, ' ');
  const terms: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) && terms.length < 12) {
    if (m[1]) {
      const phrase = m[1].replace(/"/g, '').trim();
      if (phrase) terms.push(`"${phrase}"`);
    } else {
      const word = m[2].replace(/["*^:(){}[\]]/g, '').trim();
      if (word && !/^(and|or|not|near)$/i.test(word)) terms.push(`"${word}"*`);
    }
  }
  return terms.length ? terms.join(' AND ') : null;
}

function idParam(id: unknown): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, 'Bad id');
  return id;
}

export async function registerNoteRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, store, collab, hub } = deps;

  // ---------------------------------------------------------------- sync

  app.get<{ Querystring: { since?: string; epoch?: string } }>('/api/sync', async (req) => {
    const { user } = requireUser(req);
    return store.syncFor(user.id, Number(req.query.since) || 0, Number(req.query.epoch) || 0);
  });

  app.post('/api/ysync', { bodyLimit: 32 * 1024 * 1024 }, async (req) => {
    const { user } = requireUser(req);
    const b = (req.body ?? {}) as { items?: Array<{ id: string; sv?: string; update?: string; full?: boolean }> };
    if (!Array.isArray(b.items)) throw new HttpError(400, 'items required');
    return { items: await collab.ysync(user.id, b.items) };
  });

  app.get('/api/events', (req, reply) => {
    const { user, session } = requireUser(req);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    });
    res.write(`retry: 4000\nevent: hello\ndata: {}\n\n`);
    const remove = hub.add(user.id, session.id, res);
    req.raw.on('close', remove);
  });

  // ---------------------------------------------------------------- folders

  app.post('/api/folders', async (req) => {
    const { user } = requireUser(req);
    const b = (req.body ?? {}) as { id?: string; parentId?: string; name?: string };
    const parentId = b.parentId ? idParam(b.parentId) : store.rootFolder(user.id)?.id;
    if (!parentId) throw new HttpError(404, 'Notebook not found');
    const row = await store.createFolder(user.id, parentId, clampStr(b.name, 200), b.id ? idParam(b.id) : undefined);
    return store.folderDTO(row, store.access(user.id, row) ?? 'read');
  });

  app.patch<{ Params: { id: string } }>('/api/folders/:id', async (req) => {
    const { user } = requireUser(req);
    const b = (req.body ?? {}) as { name?: string; parentId?: string };
    const row = await store.updateFolder(user.id, idParam(req.params.id), {
      name: b.name === undefined ? undefined : clampStr(b.name, 200),
      parentId: b.parentId ? idParam(b.parentId) : undefined,
    });
    return store.folderDTO(row, store.access(user.id, row) ?? 'read');
  });

  app.delete<{ Params: { id: string } }>('/api/folders/:id', async (req) => {
    const { user } = requireUser(req);
    const t = await store.trashFolder(user.id, idParam(req.params.id));
    return { trashId: t.id };
  });

  app.get<{ Params: { id: string } }>('/api/folders/:id/shares', async (req) => {
    const { user } = requireUser(req);
    const { folder } = store.requireFolder(user.id, idParam(req.params.id), 'owner');
    return store.sharesOf(folder.id);
  });

  app.put<{ Params: { id: string; userId: string } }>('/api/folders/:id/shares/:userId', async (req) => {
    const { user } = requireUser(req);
    const perm = (req.body as { permission?: string } | undefined)?.permission;
    if (perm !== 'read' && perm !== 'write') throw new HttpError(400, 'permission must be read or write');
    const target = Number(req.params.userId);
    store.setShare(user.id, idParam(req.params.id), target, perm);
    audit(db, 'share.set', { userId: user.id, username: user.username, ip: req.ip, detail: `${req.params.id} → ${target} (${perm})` });
    return store.sharesOf(req.params.id);
  });

  app.delete<{ Params: { id: string; userId: string } }>('/api/folders/:id/shares/:userId', async (req) => {
    const { user } = requireUser(req);
    const target = Number(req.params.userId);
    store.setShare(user.id, idParam(req.params.id), target, null);
    audit(db, 'share.removed', { userId: user.id, username: user.username, ip: req.ip, detail: `${req.params.id} → ${target}` });
    return store.sharesOf(req.params.id);
  });

  // ---------------------------------------------------------------- notes

  app.post('/api/notes', async (req) => {
    const { user } = requireUser(req);
    const b = (req.body ?? {}) as { id?: string; folderId?: string; title?: string; text?: string; state?: string };
    const folderId = b.folderId ? idParam(b.folderId) : store.rootFolder(user.id)?.id;
    if (!folderId) throw new HttpError(404, 'Notebook not found');
    const id = b.id ? idParam(b.id) : undefined;
    let text = typeof b.text === 'string' ? b.text.slice(0, 5_000_000) : '';
    if (b.state) {
      // Created offline: its Yjs history is the starting point, so seed it before the file exists.
      if (!id) throw new HttpError(400, 'An offline note needs its id');
      store.requireFolder(user.id, folderId, 'write');
      const existing = store.note(id);
      if (!existing) {
        try {
          text = collab.seed(id, Buffer.from(b.state, 'base64'));
        } catch {
          throw new HttpError(400, 'Unreadable note state');
        }
      }
    }
    const { note } = await store.createNote(user.id, folderId, { id, title: clampStr(b.title, 300), text });
    const access = store.access(user.id, store.folder(note.folder_id)!);
    return store.noteDTO(note, access);
  });

  app.get<{ Params: { id: string } }>('/api/notes/:id', async (req) => {
    const { user } = requireUser(req);
    const { note, access } = store.requireNote(user.id, idParam(req.params.id), 'read');
    const text = (await collab.currentText(note.id)) ?? '';
    return { note: store.noteDTO(note, access), text };
  });

  app.patch<{ Params: { id: string } }>('/api/notes/:id', async (req) => {
    const { user } = requireUser(req);
    const b = (req.body ?? {}) as { title?: string; folderId?: string };
    const note = await store.updateNote(user.id, idParam(req.params.id), {
      title: b.title === undefined ? undefined : clampStr(b.title, 300),
      folderId: b.folderId ? idParam(b.folderId) : undefined,
    });
    return store.noteDTO(note, store.access(user.id, store.folder(note.folder_id)!));
  });

  app.delete<{ Params: { id: string } }>('/api/notes/:id', async (req) => {
    const { user } = requireUser(req);
    const t = await store.trashNote(user.id, idParam(req.params.id));
    return { trashId: t.id };
  });

  app.get<{ Params: { id: string } }>('/api/notes/:id/backlinks', async (req) => {
    const { user } = requireUser(req);
    const { note } = store.requireNote(user.id, idParam(req.params.id), 'read');
    const rows = db
      .prepare(
        `SELECT DISTINCT n.id AS id FROM note_links l JOIN notes n ON n.id = l.note_id
         WHERE n.deleted = 0 AND n.id != ? AND (
           (l.kind = 'wiki' AND l.target = ?) OR (l.kind = 'path' AND l.target = ? AND n.space_id = ?)
         ) LIMIT 200`,
      )
      .all(note.id, note.title.toLowerCase().normalize('NFC'), note.path, note.space_id) as Array<{ id: string }>;
    const out = [];
    for (const r of rows) {
      const n = store.note(r.id);
      const f = n ? store.folder(n.folder_id) : undefined;
      if (n && f && store.access(user.id, f)) out.push({ id: n.id, title: n.title, folderId: n.folder_id, excerpt: n.excerpt });
    }
    return out;
  });

  // ---------------------------------------------------------------- history

  app.get<{ Params: { id: string } }>('/api/notes/:id/history', async (req) => {
    const { user } = requireUser(req);
    const { note } = store.requireNote(user.id, idParam(req.params.id), 'read');
    return collab.history.list(note.id);
  });

  app.get<{ Params: { hid: string } }>('/api/history/:hid', async (req) => {
    const { user } = requireUser(req);
    const h = collab.history.get(Number(req.params.hid));
    if (!h) throw new HttpError(404, 'Version not found');
    store.requireNote(user.id, h.noteId, 'read');
    return h;
  });

  app.post<{ Params: { hid: string } }>('/api/history/:hid/restore', async (req) => {
    const { user } = requireUser(req);
    const h = collab.history.get(Number(req.params.hid));
    if (!h) throw new HttpError(404, 'Version not found');
    store.requireNote(user.id, h.noteId, 'write');
    await collab.restoreText(user.id, h.noteId, h.text);
    return { ok: true };
  });

  // ---------------------------------------------------------------- attachments

  app.post<{ Params: { id: string } }>('/api/notes/:id/attachments', async (req) => {
    const { user } = requireUser(req);
    const id = idParam(req.params.id);
    store.requireNote(user.id, id, 'write');
    const part = await req.file();
    if (!part) throw new HttpError(400, 'No file');
    const saved = await store.saveAttachment(user.id, id, part.filename || 'file', part.file);
    if (part.file.truncated) throw new HttpError(413, 'That file is too large');
    return { ...saved, mime: mimeFor(saved.name) };
  });

  // Every picture and file in the notes you can see: what the apps keep for offline.
  app.get('/api/offline-files', async (req, reply) => {
    const { user } = requireUser(req);
    reply.header('Cache-Control', 'no-store');
    return { files: await store.filesFor(user.id) };
  });

  app.get<{ Params: { spaceId: string; '*': string } }>('/api/files/:spaceId/*', async (req, reply) => {
    const { user } = requireUser(req);
    const spaceId = Number(req.params.spaceId);
    const rel = req.params['*'];
    if (!Number.isInteger(spaceId) || !store.user(spaceId) || !store.fileAccess(user.id, spaceId, rel)) throw new HttpError(404, 'File not found');
    let abs: string;
    try {
      abs = resolveIn(store.spaceRoot(spaceId), rel);
    } catch {
      throw new HttpError(404, 'File not found');
    }
    let st: fs.Stats;
    try {
      st = await fsp.lstat(abs);
    } catch {
      throw new HttpError(404, 'File not found');
    }
    if (!st.isFile()) throw new HttpError(404, 'File not found');
    const etag = fileEtag(st);
    const mime = mimeFor(abs);
    reply
      .header('ETag', etag)
      .header('Cache-Control', 'private, max-age=300')
      .header('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox")
      .header('Content-Disposition', `${isInlineSafe(mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`);
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    reply.type(mime).header('Content-Length', st.size);
    return reply.send(fs.createReadStream(abs));
  });

  // ---------------------------------------------------------------- search

  app.get<{ Querystring: { q?: string } }>('/api/search', async (req) => {
    const { user } = requireUser(req);
    const q = ftsQuery(clampStr(req.query.q, 300));
    if (!q) return [];
    const rows = db
      .prepare(
        `SELECT n.id AS id, n.space_id AS spaceId, n.folder_id AS folderId, n.title AS title, n.updated_ms AS updatedMs,
                snippet(notes_fts, 1, char(1), char(2), '…', 14) AS snippet
         FROM notes_fts JOIN notes n ON n.rowid = notes_fts.rowid
         WHERE notes_fts MATCH ? AND n.deleted = 0
         ORDER BY bm25(notes_fts, 8.0, 1.0) LIMIT 400`,
      )
      .all(q) as Array<{ id: string; spaceId: number; folderId: string; title: string; updatedMs: number; snippet: string }>;
    const out = [];
    const cache = new Map<string, boolean>();
    for (const r of rows) {
      let ok = cache.get(r.folderId);
      if (ok === undefined) {
        const f = store.folder(r.folderId);
        ok = !!f && !!store.access(user.id, f);
        cache.set(r.folderId, ok);
      }
      if (ok) out.push(r);
      if (out.length >= 60) break;
    }
    return out;
  });

  // ---------------------------------------------------------------- trash

  app.get('/api/trash', async (req) => {
    const { user } = requireUser(req);
    return store.trashFor(user.id).map((t) => ({
      id: t.id,
      kind: t.kind,
      spaceId: t.space_id,
      title: t.title,
      originalPath: t.original_path,
      trashedMs: t.trashed_ms,
      trashedBy: t.trashed_by,
      origin: t.origin,
      itemCount: t.item_count,
      expiresMs: t.trashed_ms + deps.config.trashDays * 86_400_000,
    }));
  });

  app.get<{ Params: { id: string } }>('/api/trash/:id/text', async (req) => {
    const { user } = requireUser(req);
    const text = await store.trashedNoteText(user.id, idParam(req.params.id));
    if (text === null) throw new HttpError(404, 'Not in the trash');
    return { text };
  });

  app.post<{ Params: { id: string } }>('/api/trash/:id/restore', async (req) => {
    const { user } = requireUser(req);
    return store.restoreTrash(user.id, idParam(req.params.id));
  });

  app.delete<{ Params: { id: string } }>('/api/trash/:id', async (req) => {
    const { user } = requireUser(req);
    await store.purgeTrash(user.id, idParam(req.params.id));
    return { ok: true };
  });

  app.delete('/api/trash', async (req) => {
    const { user } = requireUser(req);
    const own = store.trashFor(user.id).filter((t) => t.space_id === user.id);
    for (const t of own) await store.purgeTrash(user.id, t.id);
    return { ok: true, count: own.length };
  });
}
