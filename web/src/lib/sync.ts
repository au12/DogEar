import * as Y from 'yjs';
import { batch } from '@preact/signals';
import { ApiError, api, getCsrf, isNetworkError } from './api';
import { fileSync } from './files';
import { idbAll, idbBulk, idbClearAll, idbDelete, idbGet, idbPut } from './idb';
import { applyRemote, isOpen, localState, openDirty, seedLocalDoc, setPendingHook, textOfState, type DocRecord } from './docs';
import {
  type Folder,
  type Note,
  type Person,
  type ShareIn,
  type ShareOut,
  folders,
  initialSyncDone,
  lastSyncedMs,
  me,
  myRoot,
  notes,
  online,
  pendingChanges,
  people,
  reachable,
  sharesIn,
  sharesOut,
  syncing,
  toast,
} from './state';
import { b64decode, b64encode, debounce, newId, safeName } from './util';

type Op =
  | { seq?: number; kind: 'createNote'; id: string; folderId: string; title: string; fallback?: boolean }
  | { seq?: number; kind: 'updateNote'; id: string; title?: string; folderId?: string }
  | { seq?: number; kind: 'trashNote'; id: string }
  | { seq?: number; kind: 'createFolder'; id: string; parentId: string; name: string }
  | { seq?: number; kind: 'updateFolder'; id: string; name?: string; parentId?: string }
  | { seq?: number; kind: 'trashFolder'; id: string }
  | { seq?: number; kind: 'prefs'; id: 'me'; prefs: Record<string, unknown> };

interface SyncResponse {
  cursor: number;
  epoch: number;
  full: boolean;
  folders: Folder[];
  notes: Note[];
  removedFolders: string[];
  removedNotes: string[];
  sharesOut: ShareOut[];
  sharesIn: ShareIn[];
  people: Person[];
}

let cursor = 0;
let epoch = 0;
let events: EventSource | null = null;
let started = false;
const pendingTargets = new Set<string>();

export const KEEP_OFFLINE_KEY = 'dogear.keepOffline';
export function keepOffline(): boolean {
  return localStorage.getItem(KEEP_OFFLINE_KEY) !== '0';
}

// ---------------------------------------------------------------- local copy

/** Loads the on-device copy so the app works instantly, online or not. */
export async function loadLocal(userId: number): Promise<void> {
  const owner = await idbGet<number>('meta', 'userId').catch(() => undefined);
  if (owner !== undefined && owner !== userId) await idbClearAll();
  await idbPut('meta', userId, 'userId');
  cursor = (await idbGet<number>('meta', 'cursor')) ?? 0;
  epoch = (await idbGet<number>('meta', 'epoch')) ?? 0;
  const [fs, ns, ops] = await Promise.all([idbAll<Folder>('folders'), idbAll<Note>('notes'), idbAll<Op>('outbox')]);
  const ppl = (await idbGet<Person[]>('meta', 'people')) ?? [];
  const sOut = (await idbGet<ShareOut[]>('meta', 'sharesOut')) ?? [];
  const sIn = (await idbGet<ShareIn[]>('meta', 'sharesIn')) ?? [];
  pendingTargets.clear();
  for (const op of ops) pendingTargets.add(op.id);
  batch(() => {
    folders.value = new Map(fs.map((f) => [f.id, f]));
    notes.value = new Map(ns.map((n) => [n.id, n]));
    people.value = new Map(ppl.map((p) => [p.id, p]));
    sharesOut.value = sOut;
    sharesIn.value = sIn;
  });
  if (fs.length) initialSyncDone.value = true;
  void updatePending();
}

export async function wipeLocal(): Promise<void> {
  await idbClearAll().catch(() => undefined);
  if ('caches' in window) {
    for (const key of await caches.keys()) if (key.startsWith('dogear-files')) await caches.delete(key);
  }
  cursor = 0;
  epoch = 0;
  pendingTargets.clear();
  batch(() => {
    folders.value = new Map();
    notes.value = new Map();
    people.value = new Map();
    sharesOut.value = [];
    sharesIn.value = [];
    initialSyncDone.value = false;
  });
}

async function updatePending(): Promise<void> {
  const ops = await idbAll<Op>('outbox').catch(() => [] as Op[]);
  const docs = await idbAll<DocRecord>('docs').catch(() => [] as DocRecord[]);
  const dirtyClosed = docs.filter((d) => d.dirty && !isOpen(d.id)).length;
  pendingChanges.value = ops.length + dirtyClosed + openDirty();
}
setPendingHook(debounce(() => void updatePending(), 300));

// ---------------------------------------------------------------- pulling changes

let pulling: Promise<void> | null = null;
let pullAgain = false;

export function pull(): Promise<void> {
  if (pulling) {
    pullAgain = true;
    return pulling;
  }
  pulling = (async () => {
    do {
      pullAgain = false;
      await pullOnce();
    } while (pullAgain);
  })().finally(() => {
    pulling = null;
  });
  return pulling;
}

async function pullOnce(): Promise<void> {
  if (!me.value) return;
  syncing.value = true;
  try {
    const res = await api<SyncResponse>('GET', `/api/sync?since=${cursor}&epoch=${epoch}`);
    reachable.value = true;
    await apply(res);
    lastSyncedMs.value = Date.now();
    initialSyncDone.value = true;
    void docSync();
  } catch (err) {
    if (isNetworkError(err)) reachable.value = false;
    else throw err;
  } finally {
    syncing.value = false;
  }
}

async function apply(res: SyncResponse): Promise<void> {
  const nextFolders = res.full ? new Map<string, Folder>() : new Map(folders.value);
  const nextNotes = res.full ? new Map<string, Note>() : new Map(notes.value);
  if (res.full) {
    // Keep what was made on this device and isn't on the server yet.
    for (const f of folders.value.values()) if (f.local) nextFolders.set(f.id, f);
    for (const n of notes.value.values()) if (n.local) nextNotes.set(n.id, n);
  }
  for (const id of res.removedFolders) if (!pendingTargets.has(id)) nextFolders.delete(id);
  for (const id of res.removedNotes) if (!pendingTargets.has(id)) nextNotes.delete(id);
  for (const f of res.folders) if (!pendingTargets.has(f.id) || !folders.value.has(f.id)) nextFolders.set(f.id, f);
  for (const n of res.notes) {
    if (pendingTargets.has(n.id) && notes.value.has(n.id)) {
      // Keep the local title/notebook until our change lands, but take fresh content metadata.
      const mine = notes.value.get(n.id)!;
      nextNotes.set(n.id, { ...n, title: mine.title, folderId: mine.folderId, path: mine.path });
    } else nextNotes.set(n.id, n);
  }
  batch(() => {
    folders.value = nextFolders;
    notes.value = nextNotes;
    people.value = new Map(res.people.map((p) => [p.id, p]));
    sharesOut.value = res.sharesOut;
    sharesIn.value = res.sharesIn;
  });
  cursor = res.cursor;
  epoch = res.epoch;
  await idbBulk('folders', [...nextFolders.values()], [], true);
  await idbBulk('notes', [...nextNotes.values()], [], true);
  await Promise.all([
    idbPut('meta', cursor, 'cursor'),
    idbPut('meta', epoch, 'epoch'),
    idbPut('meta', res.people, 'people'),
    idbPut('meta', res.sharesOut, 'sharesOut'),
    idbPut('meta', res.sharesIn, 'sharesIn'),
  ]);
  if (res.removedNotes.length) {
    for (const id of res.removedNotes) if (!pendingTargets.has(id)) await idbDelete('docs', id).catch(() => undefined);
  }
}

// ---------------------------------------------------------------- note text in the background

let docSyncRunning = false;
let docSyncAgain = false;

/** Pushes changes made offline and pulls changes for notes kept on this device. */
export async function docSync(): Promise<void> {
  if (docSyncRunning) {
    docSyncAgain = true;
    return;
  }
  if (!online.value || !me.value) return;
  docSyncRunning = true;
  try {
    do {
      docSyncAgain = false;
      const docs = new Map((await idbAll<DocRecord>('docs')).map((d) => [d.id, d]));
      const keepAll = keepOffline();
      const ids: string[] = [];
      for (const n of notes.value.values()) {
        if (n.local || isOpen(n.id)) continue;
        const d = docs.get(n.id);
        if ((d && (d.dirty || d.rev < n.rev)) || (!d && keepAll)) ids.push(n.id);
      }
      for (let i = 0; i < ids.length; i += 25) {
        const chunk = ids.slice(i, i + 25);
        const items = chunk.map((id) => {
          const d = docs.get(id);
          const n = notes.value.get(id)!;
          return {
            id,
            sv: d ? b64encode(Y.encodeStateVectorFromUpdate(d.state)) : undefined,
            update: d && d.dirty && n.writable ? b64encode(d.state) : undefined,
          };
        });
        let res: { items: Array<{ id: string; update?: string; rev?: number; error?: string }> };
        try {
          res = await api('POST', '/api/ysync', { items }, { timeoutMs: 60_000 });
        } catch (err) {
          if (isNetworkError(err)) reachable.value = false;
          return;
        }
        for (const item of res.items) {
          if (isOpen(item.id)) {
            if (item.update) applyRemote(item.id, b64decode(item.update));
            continue;
          }
          const d = docs.get(item.id);
          if (item.error) {
            if (item.error === 'gone' || item.error === 'forbidden') {
              // Keep unsent text from vanishing: anything dirty stays until the note list confirms it's gone.
              if (!d?.dirty) await idbDelete('docs', item.id).catch(() => undefined);
            }
            continue;
          }
          if (!item.update) continue;
          const update = b64decode(item.update);
          const merged = d ? Y.mergeUpdates([d.state, update]) : update;
          await idbPut('docs', { id: item.id, state: merged, text: textOfState(merged), rev: item.rev ?? 0, dirty: false } satisfies DocRecord);
        }
      }
      if (ids.length && keepAll && 'storage' in navigator && navigator.storage.persist) void navigator.storage.persist().catch(() => false);
    } while (docSyncAgain);
  } finally {
    docSyncRunning = false;
    void updatePending();
    if (reachable.value) void fileSync(keepOffline);
  }
}

// ---------------------------------------------------------------- outbox (changes made here, sent in order)

let processing = false;

async function enqueue(op: Op): Promise<void> {
  // Fold consecutive renames of the same thing into one request.
  if (op.kind === 'updateNote' || op.kind === 'updateFolder' || op.kind === 'prefs') {
    const ops = await idbAll<Op>('outbox');
    const last = ops[ops.length - 1];
    if (last && last.kind === op.kind && last.id === op.id && !processing) {
      await idbPut('outbox', { ...last, ...op, seq: last.seq });
      void processOutbox();
      return;
    }
  }
  pendingTargets.add(op.id);
  await idbPut('outbox', op);
  void updatePending();
  void processOutbox();
}

let refreshSession: (() => Promise<boolean>) | null = null;
export function setSessionRefresher(fn: () => Promise<boolean>): void {
  refreshSession = fn;
}

export async function processOutbox(): Promise<void> {
  if (processing || !me.value) return;
  // Started offline: get a fresh request token before sending anything.
  if (!getCsrf() && !(await refreshSession?.())) return;
  processing = true;
  try {
    for (;;) {
      const ops = await idbAll<Op>('outbox');
      if (!ops.length) break;
      const op = ops[0];
      try {
        await send(op);
        await idbDelete('outbox', op.seq!);
        reachable.value = true;
      } catch (err) {
        if (isNetworkError(err)) {
          reachable.value = false;
          break;
        }
        if (err instanceof ApiError && err.status === 401) break;
        if (op.kind === 'createNote' && !op.fallback && err instanceof ApiError && (err.status === 403 || err.status === 404) && myRoot.value) {
          // Its notebook is gone or read-only: keep the note, in your top level.
          await idbPut('outbox', { ...op, folderId: myRoot.value.id, fallback: true });
          toast("A note couldn't go where you put it, so it's in your top level.");
          continue;
        }
        await idbDelete('outbox', op.seq!);
        toast(err instanceof ApiError ? err.message : "A change couldn't be saved", { tone: 'error' });
        needsFullPull = true;
      }
    }
  } finally {
    processing = false;
    const remaining = await idbAll<Op>('outbox').catch(() => [] as Op[]);
    pendingTargets.clear();
    for (const o of remaining) pendingTargets.add(o.id);
    void updatePending();
    if (needsFullPull) {
      needsFullPull = false;
      epoch = -1;
    }
    if (!remaining.length) void pull().catch(() => undefined);
  }
}
let needsFullPull = false;

function upsertNote(n: Note): void {
  const map = new Map(notes.value);
  map.set(n.id, n);
  notes.value = map;
  void idbPut('notes', n);
}

function upsertFolder(f: Folder): void {
  const map = new Map(folders.value);
  map.set(f.id, f);
  folders.value = map;
  void idbPut('folders', f);
}

async function send(op: Op): Promise<void> {
  switch (op.kind) {
    case 'createNote': {
      const state = await localState(op.id);
      const n = await api<Note>('POST', '/api/notes', { id: op.id, folderId: op.folderId, title: op.title, state: b64encode(state) });
      const cur = notes.value.get(op.id);
      upsertNote({ ...n, title: cur && cur.title !== op.title ? cur.title : n.title, local: false });
      return;
    }
    case 'updateNote': {
      const n = await api<Note>('PATCH', `/api/notes/${op.id}`, { title: op.title, folderId: op.folderId });
      upsertNote(n);
      return;
    }
    case 'trashNote':
      await api('DELETE', `/api/notes/${op.id}`);
      return;
    case 'createFolder': {
      const f = await api<Folder>('POST', '/api/folders', { id: op.id, parentId: op.parentId, name: op.name });
      upsertFolder({ ...f, local: false });
      return;
    }
    case 'updateFolder': {
      const f = await api<Folder>('PATCH', `/api/folders/${op.id}`, { name: op.name, parentId: op.parentId });
      upsertFolder(f);
      // Paths of everything inside changed; fetch them.
      void pull();
      return;
    }
    case 'trashFolder':
      await api('DELETE', `/api/folders/${op.id}`);
      return;
    case 'prefs': {
      const u = await api('PATCH', '/api/me', { prefs: op.prefs });
      me.value = u;
      return;
    }
  }
}

// ---------------------------------------------------------------- actions the UI calls

function folderPath(parent: Folder | undefined, name: string): string {
  return parent && parent.path ? `${parent.path}/${name}` : name;
}

function uniqueTitle(folderId: string, base: string, exceptId?: string): string {
  const taken = new Set<string>();
  for (const n of notes.value.values()) if (n.folderId === folderId && n.id !== exceptId) taken.add(n.title.toLowerCase());
  let t = base;
  for (let i = 2; taken.has(t.toLowerCase()); i++) t = `${base} (${i})`;
  return t;
}

export async function createNote(folderId: string, opts: { title?: string; text?: string } = {}): Promise<string> {
  const folder = folders.value.get(folderId) ?? myRoot.value!;
  const id = newId();
  const title = uniqueTitle(folder.id, safeName(opts.title ?? '', 'Untitled'));
  await seedLocalDoc(id, opts.text ?? '');
  const now = Date.now();
  upsertNote({
    id,
    spaceId: folder.spaceId,
    folderId: folder.id,
    path: folderPath(folder, `${title}.md`),
    title,
    excerpt: '',
    tags: [],
    size: 0,
    createdMs: now,
    updatedMs: now,
    updatedBy: me.value?.id ?? null,
    rev: 0,
    writable: true,
    local: true,
  });
  await enqueue({ kind: 'createNote', id, folderId: folder.id, title });
  return id;
}

export async function renameNote(id: string, rawTitle: string): Promise<void> {
  const n = notes.value.get(id);
  if (!n) return;
  const title = uniqueTitle(n.folderId, safeName(rawTitle, n.title), id);
  if (title === n.title) return;
  const parent = folders.value.get(n.folderId);
  upsertNote({ ...n, title, path: folderPath(parent, `${title}.md`) });
  if (n.local) {
    // Not on the server yet: the pending create carries the new title.
    const ops = await idbAll<Op>('outbox');
    const create = ops.find((o) => o.kind === 'createNote' && o.id === id);
    if (create && !processing) {
      await idbPut('outbox', { ...create, title });
      return;
    }
  }
  await enqueue({ kind: 'updateNote', id, title });
}

export async function moveNote(id: string, folderId: string): Promise<void> {
  const n = notes.value.get(id);
  const f = folders.value.get(folderId);
  if (!n || !f || n.folderId === folderId) return;
  const title = uniqueTitle(folderId, n.title, id);
  upsertNote({ ...n, folderId, spaceId: f.spaceId, title, path: folderPath(f, `${title}.md`) });
  await enqueue({ kind: 'updateNote', id, folderId });
}

export async function trashNote(id: string): Promise<void> {
  const n = notes.value.get(id);
  if (!n) return;
  const map = new Map(notes.value);
  map.delete(id);
  notes.value = map;
  await idbDelete('notes', id);
  if (n.local) {
    // Never reached the server: keep the text in the trash anyway by creating then deleting.
    await enqueue({ kind: 'trashNote', id });
    return;
  }
  await enqueue({ kind: 'trashNote', id });
}

export async function createFolder(parentId: string, rawName: string): Promise<string> {
  const parent = folders.value.get(parentId) ?? myRoot.value!;
  const taken = new Set([...folders.value.values()].filter((f) => f.parentId === parent.id).map((f) => f.name.toLowerCase()));
  const base = safeName(rawName, 'New notebook');
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} (${i})`;
  const id = newId();
  upsertFolder({ id, spaceId: parent.spaceId, parentId: parent.id, path: folderPath(parent, name), name, rev: 0, access: parent.access === 'read' ? 'read' : parent.access, local: true });
  await enqueue({ kind: 'createFolder', id, parentId: parent.id, name });
  return id;
}

export async function renameFolder(id: string, rawName: string): Promise<void> {
  const f = folders.value.get(id);
  if (!f) return;
  const name = safeName(rawName, f.name);
  if (name === f.name) return;
  const parent = f.parentId ? folders.value.get(f.parentId) : undefined;
  upsertFolder({ ...f, name, path: folderPath(parent, name) });
  await enqueue({ kind: 'updateFolder', id, name });
}

export async function moveFolder(id: string, parentId: string): Promise<void> {
  const f = folders.value.get(id);
  const p = folders.value.get(parentId);
  if (!f || !p || f.parentId === parentId || p.spaceId !== f.spaceId) return;
  upsertFolder({ ...f, parentId, path: folderPath(p, f.name) });
  await enqueue({ kind: 'updateFolder', id, parentId });
}

export async function trashFolder(id: string): Promise<void> {
  const f = folders.value.get(id);
  if (!f) return;
  const drop = new Set<string>();
  for (const x of folders.value.values()) if (x.id === id || (x.spaceId === f.spaceId && x.path.startsWith(`${f.path}/`))) drop.add(x.id);
  batch(() => {
    folders.value = new Map([...folders.value].filter(([k]) => !drop.has(k)));
    notes.value = new Map([...notes.value].filter(([, n]) => !drop.has(n.folderId)));
  });
  await enqueue({ kind: 'trashFolder', id });
}

export async function setDogear(noteId: string, on: boolean): Promise<void> {
  const u = me.value;
  if (!u) return;
  const list = (u.prefs.dogears ?? []).filter((x) => x !== noteId);
  if (on) list.unshift(noteId);
  const prefs = { ...u.prefs, dogears: list.slice(0, 300) };
  me.value = { ...u, prefs };
  await enqueue({ kind: 'prefs', id: 'me', prefs });
}

// ---------------------------------------------------------------- lifecycle

const pullSoon = debounce(() => void pull().catch(() => undefined), 150);

export function startSync(): void {
  if (started) return;
  started = true;
  const connectEvents = () => {
    events?.close();
    events = new EventSource('/api/events');
    events.addEventListener('changed', () => pullSoon());
    events.addEventListener('hello', () => {
      reachable.value = true;
      void (async () => {
        if (!getCsrf()) await refreshSession?.();
        pullSoon();
        void processOutbox();
      })();
    });
    events.addEventListener('signed-out', () => {
      events?.close();
      window.dispatchEvent(new Event('dogear:signed-out'));
    });
    events.onerror = () => {
      if (!navigator.onLine) reachable.value = false;
    };
  };
  connectEvents();
  window.addEventListener('online', () => {
    online.value = true;
    connectEvents();
    void processOutbox();
    pullSoon();
  });
  window.addEventListener('offline', () => {
    online.value = false;
    reachable.value = false;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      pullSoon();
      void processOutbox();
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      void processOutbox();
      void docSync();
    }
  }, 60_000);
  void processOutbox();
  void pull().catch(() => undefined);
}

export function stopSync(): void {
  events?.close();
  events = null;
  started = false;
}

export async function forceFullSync(): Promise<void> {
  epoch = -1;
  await pull();
}
