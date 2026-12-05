import { signal } from '@preact/signals';

/** What the middle column shows. */
export type ListView =
  | { kind: 'folder'; id: string }
  | { kind: 'all' }
  | { kind: 'dogeared' }
  | { kind: 'tag'; tag: string }
  | { kind: 'trash' };

export type Screen =
  | { kind: 'notes'; noteId: string | null }
  | { kind: 'settings'; section: string }
  | { kind: 'admin'; section: string }
  | { kind: 'invite'; token: string }
  | { kind: 'setup' };

export type MobilePane = 'nav' | 'list' | 'note';

export const screen = signal<Screen>(parse(location.pathname));
export const listView = signal<ListView>(restoreList());
export const mobilePane = signal<MobilePane>(screen.value.kind === 'notes' && screen.value.noteId ? 'note' : 'list');

function parse(pathname: string): Screen {
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] === 'n' && parts[1]) return { kind: 'notes', noteId: decodeURIComponent(parts[1]) };
  if (parts[0] === 'settings') return { kind: 'settings', section: parts[1] ?? 'account' };
  if (parts[0] === 'admin') return { kind: 'admin', section: parts[1] ?? 'people' };
  if (parts[0] === 'invite') return { kind: 'invite', token: location.hash.slice(1) };
  if (parts[0] === 'setup') return { kind: 'setup' };
  return { kind: 'notes', noteId: null };
}

function toPath(s: Screen): string {
  switch (s.kind) {
    case 'notes':
      return s.noteId ? `/n/${encodeURIComponent(s.noteId)}` : '/';
    case 'settings':
      return `/settings/${s.section}`;
    case 'admin':
      return `/admin/${s.section}`;
    case 'invite':
      return '/invite';
    case 'setup':
      return '/setup';
  }
}

function restoreList(): ListView {
  try {
    const raw = sessionStorage.getItem('dogear.list') ?? localStorage.getItem('dogear.list');
    if (raw) return JSON.parse(raw) as ListView;
  } catch {
    /* ignore */
  }
  return { kind: 'all' };
}

export function navigate(s: Screen, opts: { replace?: boolean; pane?: MobilePane } = {}): void {
  if (!opts.pane && (s.kind === 'settings' || s.kind === 'admin')) opts = { ...opts, pane: 'note' };
  const path = toPath(s);
  if (path !== location.pathname) {
    if (opts.replace) history.replaceState({ pane: opts.pane ?? mobilePane.value }, '', path);
    else history.pushState({ pane: opts.pane ?? mobilePane.value }, '', path);
  }
  screen.value = s;
  if (opts.pane) mobilePane.value = opts.pane;
}

export function openNote(id: string | null, opts: { replace?: boolean } = {}): void {
  navigate({ kind: 'notes', noteId: id }, { replace: opts.replace, pane: id ? 'note' : 'list' });
  if (id) localStorage.setItem('dogear.lastNote', id);
}

export function showList(view: ListView): void {
  listView.value = view;
  const raw = JSON.stringify(view);
  sessionStorage.setItem('dogear.list', raw);
  localStorage.setItem('dogear.list', raw);
  if (screen.value.kind !== 'notes') navigate({ kind: 'notes', noteId: null }, { pane: 'list' });
  else {
    history.pushState({ pane: 'list' }, '', location.pathname);
    mobilePane.value = 'list';
  }
}

export function showPane(p: MobilePane): void {
  if (p === mobilePane.value) return;
  history.pushState({ pane: p }, '', location.pathname);
  mobilePane.value = p;
}

window.addEventListener('popstate', (e) => {
  screen.value = parse(location.pathname);
  const pane = (e.state as { pane?: MobilePane } | null)?.pane;
  mobilePane.value = pane ?? (screen.value.kind === 'notes' && screen.value.noteId ? 'note' : 'list');
});
