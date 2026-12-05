import { computed, signal } from '@preact/signals';

export type Access = 'owner' | 'write' | 'read';

export interface Folder {
  id: string;
  spaceId: number;
  parentId: string | null;
  path: string;
  name: string;
  rev: number;
  access: Access;
  /** Created on this device and not on the server yet. */
  local?: boolean;
}

export interface Note {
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
  local?: boolean;
}

export interface Person {
  id: number;
  username: string;
  displayName: string;
  color: string;
}

export interface User extends Person {
  role: 'admin' | 'user';
  totpEnabled: boolean;
  recoveryCodesLeft: number;
  prefs: { dogears?: string[]; [k: string]: unknown };
}

export interface ShareOut {
  folderId: string;
  userId: number;
  permission: 'read' | 'write';
}

export interface ShareIn {
  folderId: string;
  spaceId: number;
  permission: 'read' | 'write';
}

export type AuthStage = 'loading' | 'setup' | 'signed-out' | 'mfa' | 'enroll' | 'ready';

export const auth = signal<AuthStage>('loading');
export const me = signal<User | null>(null);
export const require2fa = signal(false);
export const version = signal('');
/** How long the server keeps deleted notes. */
export const trashDays = signal(30);

export const folders = signal<Map<string, Folder>>(new Map());
export const notes = signal<Map<string, Note>>(new Map());
export const people = signal<Map<number, Person>>(new Map());
export const sharesOut = signal<ShareOut[]>([]);
export const sharesIn = signal<ShareIn[]>([]);

export const online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
/** Server reachable (not just a network interface being up). */
export const reachable = signal(true);
export const syncing = signal(false);
export const pendingChanges = signal(0);
export const lastSyncedMs = signal<number | null>(null);
export const initialSyncDone = signal(false);

export interface Toast {
  id: number;
  text: string;
  tone?: 'info' | 'error';
  action?: { label: string; run: () => void };
}
export const toasts = signal<Toast[]>([]);
let toastSeq = 0;

export function toast(text: string, opts: { tone?: 'info' | 'error'; action?: Toast['action']; ms?: number } = {}): void {
  const id = ++toastSeq;
  toasts.value = [...toasts.value.slice(-3), { id, text, tone: opts.tone, action: opts.action }];
  setTimeout(() => dismissToast(id), opts.ms ?? (opts.action ? 8000 : 4000));
}

export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

// ---------------------------------------------------------------- derived

export const myRoot = computed(() => {
  const uid = me.value?.id;
  for (const f of folders.value.values()) if (f.spaceId === uid && f.path === '') return f;
  return null;
});

export const childrenOf = computed(() => {
  const map = new Map<string, Folder[]>();
  for (const f of folders.value.values()) {
    if (!f.parentId) continue;
    const list = map.get(f.parentId) ?? [];
    list.push(f);
    map.set(f.parentId, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return map;
});

export const notesByFolder = computed(() => {
  const map = new Map<string, Note[]>();
  for (const n of notes.value.values()) {
    const list = map.get(n.folderId) ?? [];
    list.push(n);
    map.set(n.folderId, list);
  }
  return map;
});

/** Folder ids with their note counts including everything below them. */
export const deepCounts = computed(() => {
  const counts = new Map<string, number>();
  const kids = childrenOf.value;
  const byFolder = notesByFolder.value;
  const visit = (id: string): number => {
    let n = byFolder.get(id)?.length ?? 0;
    for (const c of kids.get(id) ?? []) n += visit(c.id);
    counts.set(id, n);
    return n;
  };
  for (const f of folders.value.values()) if (!counts.has(f.id) && (!f.parentId || !folders.value.has(f.parentId))) visit(f.id);
  return counts;
});

/** Roots of notebooks other people shared with me, grouped by owner. */
export const sharedRoots = computed(() => {
  const uid = me.value?.id;
  const byOwner = new Map<number, Folder[]>();
  for (const s of sharesIn.value) {
    const f = folders.value.get(s.folderId);
    if (!f || f.spaceId === uid) continue;
    // Skip shares nested inside another share I already see.
    const covered = sharesIn.value.some((o) => {
      const of = folders.value.get(o.folderId);
      return of && of.id !== f.id && of.spaceId === f.spaceId && (of.path === '' || f.path.startsWith(`${of.path}/`));
    });
    if (covered) continue;
    const list = byOwner.get(f.spaceId) ?? [];
    list.push(f);
    byOwner.set(f.spaceId, list);
  }
  return byOwner;
});

/** Who a folder of mine is shared with (direct shares on it or its ancestors). */
export function shareThreads(folder: Folder): Person[] {
  const out = new Map<number, Person>();
  const fs = folders.value;
  if (folder.spaceId === me.value?.id) {
    for (const s of sharesOut.value) {
      const f = fs.get(s.folderId);
      if (!f) continue;
      if (f.id === folder.id || f.path === '' || folder.path.startsWith(`${f.path}/`)) {
        const p = people.value.get(s.userId);
        if (p) out.set(p.id, p);
      }
    }
  } else {
    const owner = people.value.get(folder.spaceId);
    if (owner) out.set(owner.id, owner);
  }
  return [...out.values()];
}

export const tagCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const n of notes.value.values()) for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
});

export const dogears = computed(() => new Set(me.value?.prefs.dogears ?? []));

export function folderLabel(f: Folder): string {
  if (f.path !== '') return f.name;
  if (f.spaceId === me.value?.id) return 'Unfiled';
  const owner = people.value.get(f.spaceId);
  return owner ? `${owner.displayName}'s notes` : 'Notes';
}

/** Breadcrumb from the space root down to this folder. */
export function folderTrail(folderId: string): Folder[] {
  const out: Folder[] = [];
  let cur = folders.value.get(folderId);
  const guard = new Set<string>();
  while (cur && !guard.has(cur.id)) {
    guard.add(cur.id);
    out.unshift(cur);
    cur = cur.parentId ? folders.value.get(cur.parentId) : undefined;
  }
  return out;
}

export function personName(id: number | null | undefined): string {
  if (id == null) return 'outside DogEar';
  if (id === me.value?.id) return 'you';
  return people.value.get(id)?.displayName ?? 'someone';
}
