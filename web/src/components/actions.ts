import { signal } from '@preact/signals';
import { api, setCsrf } from '../lib/api';
import { resetSocket } from '../lib/docs';
import { auth, me } from '../lib/state';
import { stopSync, wipeLocal } from '../lib/sync';

/** Which overlay is open. Kept here so any component can open one. */
export const palette = signal<{ query: string } | null>(null);
export const shareDialog = signal<string | null>(null);
export const moveDialog = signal<{ kind: 'note' | 'folder'; id: string } | null>(null);
export const historyDialog = signal<string | null>(null);

export function openPalette(query = ''): void {
  palette.value = { query };
}

export function openShareDialog(folderId: string): void {
  shareDialog.value = folderId;
}

export function openMoveDialog(target: { kind: 'note' | 'folder'; id: string }): void {
  moveDialog.value = target;
}

export function openHistory(noteId: string): void {
  historyDialog.value = noteId;
}

export async function signOut(): Promise<void> {
  try {
    await api('POST', '/api/auth/logout');
  } catch {
    /* signed out locally anyway */
  }
  stopSync();
  resetSocket();
  await wipeLocal();
  localStorage.removeItem('dogear.me');
  setCsrf(null);
  me.value = null;
  auth.value = 'signed-out';
  history.replaceState(null, '', '/');
}
