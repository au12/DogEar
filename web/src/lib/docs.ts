import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { type Signal, effect, signal } from '@preact/signals';
import { getCsrf } from './api';
import { idbGet, idbPut } from './idb';
import { me, notes, pendingChanges } from './state';

export const TEXT = 'content';

export type LiveStatus = 'loading' | 'local' | 'connecting' | 'live' | 'offline' | 'gone' | 'denied';

export interface Peer {
  id: number;
  name: string;
  color: string;
}

export interface LiveDoc {
  id: string;
  doc: Y.Doc;
  awareness: Awareness;
  provider: HocuspocusProvider | null;
  status: Signal<LiveStatus>;
  synced: Signal<boolean>;
  peers: Signal<Peer[]>;
  /** True once the on-device copy (if any) has been loaded. */
  ready: Signal<boolean>;
  hasLocalCopy: boolean;
  refs: number;
  dirty: boolean;
  /** Mirrors `dirty` for the UI. */
  unsent: Signal<boolean>;
  /** When someone last typed in it while it was open here (0 if not yet). Coarse: at most every 20s. */
  changedAt: Signal<number>;
  rev: number;
  closeTimer?: ReturnType<typeof setTimeout>;
  saveTimer?: ReturnType<typeof setTimeout>;
}

export interface DocRecord {
  id: string;
  state: Uint8Array;
  text: string;
  rev: number;
  dirty: boolean;
}

const live = new Map<string, LiveDoc>();
let socket: HocuspocusProviderWebsocket | null = null;
export const socketStatus = signal<'connecting' | 'connected' | 'disconnected'>('disconnected');
let onSessionEnded: (() => void) | null = null;

export function setSessionEndedHandler(fn: () => void): void {
  onSessionEnded = fn;
}

function wsUrl(): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/collab`;
}

function getSocket(): HocuspocusProviderWebsocket {
  if (!socket) {
    socket = new HocuspocusProviderWebsocket({
      url: wsUrl(),
      autoConnect: true,
      // The retry library refuses a delay below minDelay (and then never connects).
      minDelay: 1000,
      delay: 1000,
      factor: 1.6,
      maxDelay: 20_000,
      maxAttempts: 0,
      onMaxAttemptsFailed: ({ error }) => console.warn('dogear: live connection gave up', error),
      onStatus: ({ status }) => {
        socketStatus.value = status as typeof socketStatus.value;
      },
      onClose: ({ event }) => {
        if (event?.code === 4401) onSessionEnded?.();
      },
    });
  }
  return socket;
}

/** Drops the shared socket (sign-out, or a new session token). Open notes reconnect with the new one. */
export function resetSocket(): void {
  for (const l of live.values()) disconnect(l);
  socket?.destroy();
  socket = null;
  socketStatus.value = 'disconnected';
  for (const l of live.values()) connect(l);
}

export function liveDoc(id: string): LiveDoc | undefined {
  return live.get(id);
}

export function isOpen(id: string): boolean {
  return live.has(id);
}

export function acquire(id: string): LiveDoc {
  const existing = live.get(id);
  if (existing) {
    existing.refs++;
    if (existing.closeTimer) clearTimeout(existing.closeTimer);
    existing.closeTimer = undefined;
    return existing;
  }
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const l: LiveDoc = {
    id,
    doc,
    awareness,
    provider: null,
    status: signal('loading'),
    synced: signal(false),
    peers: signal([]),
    ready: signal(false),
    hasLocalCopy: false,
    refs: 1,
    dirty: false,
    unsent: signal(false),
    changedAt: signal(0),
    rev: 0,
  };
  live.set(id, l);
  const u = me.value;
  if (u) awareness.setLocalStateField('user', { id: u.id, name: u.displayName, color: u.color });
  awareness.on('change', () => {
    const seen = new Map<number, Peer>();
    for (const [clientId, state] of awareness.getStates()) {
      if (clientId === doc.clientID) continue;
      const user = (state as { user?: Peer }).user;
      if (user && typeof user.id === 'number' && user.id !== me.value?.id) seen.set(user.id, user);
      else if (user && user.id === me.value?.id && clientId !== doc.clientID) seen.set(-clientId, { ...user, name: `${user.name} (another device)` });
    }
    l.peers.value = [...seen.values()];
  });
  doc.on('update', (_u: Uint8Array, origin: unknown) => {
    if (origin === 'idb') return;
    const fromServer = origin === l.provider || origin === 'remote';
    if (!fromServer) {
      l.dirty = true;
      l.unsent.value = true;
      bumpPending();
    }
    // Catching up on connect isn't an edit; typing here or by someone else in the note is.
    if (!fromServer || (origin === l.provider && l.synced.peek())) {
      const now = Date.now();
      if (now - l.changedAt.peek() > 20_000) l.changedAt.value = now;
    }
    scheduleSave(l);
  });
  void (async () => {
    const rec = await idbGet<DocRecord>('docs', id).catch(() => undefined);
    if (rec?.state?.length) {
      Y.applyUpdate(doc, rec.state, 'idb');
      l.hasLocalCopy = true;
      l.dirty = rec.dirty;
      l.unsent.value = rec.dirty;
      l.rev = rec.rev;
    }
    l.ready.value = true;
    l.status.value = 'local';
    connect(l);
  })();
  return l;
}

export function release(id: string): void {
  const l = live.get(id);
  if (!l) return;
  l.refs = Math.max(0, l.refs - 1);
  if (l.refs > 0) return;
  // Keep it warm briefly so flipping between notes doesn't reconnect.
  l.closeTimer = setTimeout(() => destroy(l), 20_000);
}

function destroy(l: LiveDoc): void {
  if (l.refs > 0) return;
  void save(l);
  disconnect(l);
  l.awareness.destroy();
  l.doc.destroy();
  live.delete(l.id);
}

function disconnect(l: LiveDoc): void {
  if (!l.provider) return;
  l.provider.destroy();
  l.provider = null;
  if (l.status.value !== 'gone' && l.status.value !== 'denied') l.status.value = 'local';
  l.synced.value = false;
}

/** Opens the live connection for a note once it exists on the server. */
function connect(l: LiveDoc): void {
  if (l.provider || !l.ready.value) return;
  const note = notes.value.get(l.id);
  if (!note || note.local || l.status.value === 'gone' || l.status.value === 'denied') return;
  const provider = new HocuspocusProvider({
    websocketProvider: getSocket(),
    name: `note:${l.id}`,
    document: l.doc,
    awareness: l.awareness,
    token: () => getCsrf() ?? '',
    onSynced: () => {
      l.synced.value = true;
      l.status.value = 'live';
      if (!provider.hasUnsyncedChanges) markClean(l);
    },
    onUnsyncedChanges: ({ number }) => {
      if (number === 0 && l.synced.value) markClean(l);
    },
    onStatus: ({ status }) => {
      if (status === 'connected') l.status.value = l.synced.value ? 'live' : 'connecting';
      else if (status === 'disconnected' && l.status.value !== 'gone' && l.status.value !== 'denied') {
        l.status.value = 'offline';
        l.synced.value = false;
      }
    },
    onClose: ({ event }) => {
      const reason = event?.reason;
      if (reason === 'note-gone') {
        l.status.value = 'gone';
        disconnect(l);
      } else if (reason === 'access-revoked' || reason === 'forbidden') {
        l.status.value = 'denied';
        disconnect(l);
      } else if (reason === 'access-changed') {
        disconnect(l);
        setTimeout(() => connect(l), 300);
      }
    },
    onAuthenticationFailed: ({ reason }) => {
      if (reason === 'note-gone') l.status.value = 'gone';
      else if (reason === 'unauthorized') onSessionEnded?.();
      else l.status.value = 'denied';
      disconnect(l);
    },
  });
  l.provider = provider;
  l.status.value = 'connecting';
  provider.attach();
}

function markClean(l: LiveDoc): void {
  const note = notes.value.get(l.id);
  if (note) l.rev = Math.max(l.rev, note.rev);
  if (l.dirty) {
    l.dirty = false;
    scheduleSave(l, 50);
  }
  l.unsent.value = false;
  bumpPending();
}

function scheduleSave(l: LiveDoc, ms = 400): void {
  if (l.saveTimer) clearTimeout(l.saveTimer);
  l.saveTimer = setTimeout(() => void save(l), ms);
}

async function save(l: LiveDoc): Promise<void> {
  if (l.saveTimer) clearTimeout(l.saveTimer);
  l.saveTimer = undefined;
  if (!l.ready.value) return;
  const rec: DocRecord = {
    id: l.id,
    state: Y.encodeStateAsUpdate(l.doc),
    text: l.doc.getText(TEXT).toString(),
    rev: l.rev,
    dirty: l.dirty,
  };
  l.hasLocalCopy = true;
  await idbPut('docs', rec).catch(() => undefined);
}

/** Everything the device knows about a note, for creating it on the server. */
export async function localState(id: string): Promise<Uint8Array> {
  const l = live.get(id);
  if (l) {
    if (!l.ready.value) await new Promise<void>((r) => effect(() => (l.ready.value ? r() : undefined)));
    return Y.encodeStateAsUpdate(l.doc);
  }
  const rec = await idbGet<DocRecord>('docs', id);
  if (rec?.state) return rec.state;
  return Y.encodeStateAsUpdate(new Y.Doc());
}

export async function seedLocalDoc(id: string, text: string): Promise<void> {
  const doc = new Y.Doc();
  if (text) doc.getText(TEXT).insert(0, text);
  await idbPut('docs', { id, state: Y.encodeStateAsUpdate(doc), text, rev: 0, dirty: true } satisfies DocRecord);
  doc.destroy();
}

/** Applies changes fetched in the background to an open copy, if there is one. */
export function applyRemote(id: string, update: Uint8Array): boolean {
  const l = live.get(id);
  if (!l) return false;
  Y.applyUpdate(l.doc, update, 'remote');
  return true;
}

export function openDirty(): number {
  let n = 0;
  for (const l of live.values()) if (l.dirty) n++;
  return n;
}

let pendingHook: (() => void) | null = null;
export function setPendingHook(fn: () => void): void {
  pendingHook = fn;
}
function bumpPending(): void {
  pendingHook?.();
}

// Notes created offline get their live connection as soon as the server has them.
effect(() => {
  const map = notes.value;
  for (const l of live.values()) {
    const n = map.get(l.id);
    if (n && !n.local && !l.provider) connect(l);
  }
});

export function textOfState(state: Uint8Array): string {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return doc.getText(TEXT).toString();
  } finally {
    doc.destroy();
  }
}

void pendingChanges;
