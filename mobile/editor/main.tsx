import '@fontsource-variable/atkinson-hyperlegible-next';
import '@fontsource-variable/atkinson-hyperlegible-next/wght-italic.css';
import '@fontsource-variable/atkinson-hyperlegible-mono';
import '../../web/src/rich/rich.css';
import '../../web/src/rich/toolbar.css';
import './editor.css';
import { render } from 'preact';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { TextSelection } from 'prosemirror-state';
import { createRichEditor, type RichEditor } from '../../web/src/rich/editor';
import { linkAround } from '../../web/src/rich/commands';
import { resolveRelative } from '../../web/src/lib/util';
import { NativeSocket, fromB64, hasNative, onNative, post, toB64 } from './bridge';
import { Sheets, Toolbar, editorFocused, noteTitles, readOnly, sheet, toolbarState, type ToolbarActions } from '../../web/src/rich/toolbar';

/**
 * The note editor inside the Android app. The app hands it a note (its shared-editing state,
 * as stored on the phone) and gets the state back as it changes; while online, the editor
 * also edits live with everyone else who has the note open.
 */

export interface OpenConfig {
  id: string;
  /** The note's Yjs state, base64. Empty for a note that was just created. */
  state?: string;
  /** Changes fetched in the background since, to merge in. */
  pending?: string[];
  /** Starting text for a new note (shared from another app). */
  text?: string;
  /** The phone has changes to this note the server hasn't got yet. */
  dirty?: boolean;
  readOnly?: boolean;
  /** Connect for live editing. */
  live?: boolean;
  /** https://notes.example.com */
  server?: string;
  csrf?: string;
  user?: { id: number; name: string; color: string };
  spaceId: number;
  notePath: string;
  theme?: 'light' | 'dark';
  textSize?: 'small' | 'normal' | 'large';
  align?: 'left' | 'center';
  focus?: boolean;
}

const TEXT = 'content';

interface Session {
  id: string;
  cfg: OpenConfig;
  doc: Y.Doc;
  awareness: Awareness;
  editor: RichEditor;
  provider: HocuspocusProvider | null;
  socket: HocuspocusProviderWebsocket | null;
  status: string;
  synced: boolean;
  dirty: boolean;
  saveTimer?: ReturnType<typeof setTimeout>;
}

let current: Session | null = null;
const mount = document.getElementById('note')!;

// ---------------------------------------------------------------- formulas

let katexMod: typeof import('../../web/src/lib/katex') | null = null;
const katexReady = import('../../web/src/lib/katex').then((m) => (katexMod = m));

function typeset(el: HTMLElement, tex: string, display: boolean): void {
  if (katexMod) {
    katexMod.typesetInto(el, tex, display);
    return;
  }
  el.textContent = tex;
  void katexReady.then((m) => {
    if (el.isConnected || el.parentNode) m.typesetInto(el, tex, display);
  });
}

// ---------------------------------------------------------------- saving

function save(s: Session): void {
  if (s.saveTimer) clearTimeout(s.saveTimer);
  s.saveTimer = undefined;
  post({ type: 'state', id: s.id, state: toB64(Y.encodeStateAsUpdate(s.doc)), text: s.doc.getText(TEXT).toString(), dirty: s.dirty });
}

function scheduleSave(s: Session, ms = 500): void {
  if (s.saveTimer) clearTimeout(s.saveTimer);
  s.saveTimer = setTimeout(() => save(s), ms);
}

function setStatus(s: Session, status: string): void {
  if (s.status === status) return;
  s.status = status;
  post({ type: 'status', id: s.id, status });
}

// ---------------------------------------------------------------- live editing

function wsUrl(server: string): string {
  const u = new URL(server);
  return `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}/api/collab`;
}

function markClean(s: Session): void {
  if (!s.dirty) return;
  s.dirty = false;
  scheduleSave(s, 50);
}

function connect(s: Session): void {
  if (s.provider || !s.cfg.live || !s.cfg.server) return;
  const socket = new HocuspocusProviderWebsocket({
    url: wsUrl(s.cfg.server),
    WebSocketPolyfill: hasNative() ? NativeSocket : WebSocket,
    autoConnect: true,
    minDelay: 1000,
    delay: 1000,
    factor: 1.6,
    maxDelay: 20_000,
    maxAttempts: 0,
    onClose: ({ event }) => {
      if (event?.code === 4401) post({ type: 'signedOut' });
    },
  });
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: `note:${s.id}`,
    document: s.doc,
    awareness: s.awareness,
    token: () => s.cfg.csrf ?? '',
    onSynced: () => {
      s.synced = true;
      setStatus(s, 'live');
      if (!provider.hasUnsyncedChanges) markClean(s);
    },
    onUnsyncedChanges: ({ number }) => {
      if (number === 0 && s.synced) markClean(s);
    },
    onStatus: ({ status }) => {
      if (status === 'connected') setStatus(s, s.synced ? 'live' : 'connecting');
      else if (status === 'disconnected' && s.status !== 'gone' && s.status !== 'denied') {
        s.synced = false;
        setStatus(s, 'offline');
      }
    },
    onClose: ({ event }) => {
      const reason = event?.reason;
      if (reason === 'note-gone') {
        setStatus(s, 'gone');
        disconnect(s);
      } else if (reason === 'access-revoked' || reason === 'forbidden') {
        setStatus(s, 'denied');
        disconnect(s);
      } else if (reason === 'access-changed') {
        disconnect(s);
        setTimeout(() => current === s && connect(s), 300);
      }
    },
    onAuthenticationFailed: ({ reason }) => {
      if (reason === 'note-gone') setStatus(s, 'gone');
      else if (reason === 'unauthorized') post({ type: 'signedOut' });
      else setStatus(s, 'denied');
      disconnect(s);
    },
  });
  s.provider = provider;
  s.socket = socket;
  setStatus(s, 'connecting');
  provider.attach();
}

function disconnect(s: Session): void {
  s.provider?.destroy();
  s.socket?.destroy();
  s.provider = null;
  s.socket = null;
  s.synced = false;
}

// ---------------------------------------------------------------- opening and closing

function applyLook(cfg: Pick<OpenConfig, 'theme' | 'textSize' | 'align'>): void {
  const root = document.documentElement;
  if (cfg.theme) root.dataset.theme = cfg.theme;
  if (cfg.textSize) root.dataset.size = cfg.textSize;
  if (cfg.align) root.dataset.align = cfg.align;
}

function fileSrc(cfg: OpenConfig, src: string): string | null {
  if (!src) return null;
  if (/^(https?:|data:image\/|blob:)/i.test(src)) return src;
  const m = /^\/api\/files\/(\d+)\/(.+)$/.exec(src);
  if (m) return `/files/${m[1]}/${m[2]}`;
  const rel = resolveRelative(cfg.notePath, src);
  return rel ? `/files/${cfg.spaceId}/${rel.split('/').map(encodeURIComponent).join('/')}` : null;
}

function close(): void {
  const s = current;
  if (!s) return;
  current = null;
  if (s.saveTimer || s.dirty) save(s);
  disconnect(s);
  s.editor.destroy();
  s.awareness.destroy();
  s.doc.destroy();
  mount.replaceChildren();
  toolbarState.value = null;
  sheet.value = null;
}

function open(cfg: OpenConfig): void {
  close();
  applyLook(cfg);
  const doc = new Y.Doc();
  try {
    if (cfg.state) Y.applyUpdate(doc, fromB64(cfg.state), 'load');
    for (const p of cfg.pending ?? []) Y.applyUpdate(doc, fromB64(p), 'load');
  } catch (e) {
    post({ type: 'log', level: 'error', message: `Couldn't read the note's saved state: ${String(e)}` });
  }
  const ytext = doc.getText(TEXT);
  const awareness = new Awareness(doc);
  if (cfg.user) awareness.setLocalStateField('user', { id: cfg.user.id, name: cfg.user.name, color: cfg.user.color });
  readOnly.value = !!cfg.readOnly;

  const host = document.createElement('div');
  host.className = 'rich-host';
  mount.replaceChildren(host);

  const s: Session = {
    id: cfg.id,
    cfg,
    doc,
    awareness,
    editor: null as unknown as RichEditor,
    provider: null,
    socket: null,
    status: 'local',
    synced: false,
    dirty: !!cfg.dirty,
  };
  current = s;

  if (!cfg.state && cfg.text && !ytext.length) {
    ytext.insert(0, cfg.text);
    s.dirty = true;
  }
  doc.on('update', (_u: Uint8Array, origin: unknown) => {
    if (origin === 'load') return;
    if (origin !== s.provider && origin !== 'remote') s.dirty = true;
    scheduleSave(s);
  });

  s.editor = createRichEditor({
    mount: host,
    ytext,
    awareness,
    readOnly: !!cfg.readOnly,
    placeholder: cfg.readOnly ? '' : 'Start writing',
    // Keep the cursor clear of the formatting bar.
    scrollMargin: { top: 24, bottom: 150, left: 0, right: 0 },
    typeset,
    resolveSrc: (src) => fileSrc(cfg, src),
    onLink: (href) => post({ type: 'openLink', href }),
    onWiki: (target) => post({ type: 'openWiki', target }),
    onTag: (tag) => post({ type: 'openTag', tag }),
    onEditLink: (href, text) => (sheet.value = { kind: 'link', href, text, editing: true }),
    onState: (st) => (toolbarState.value = st),
    onPeers: (peers) => post({ type: 'peers', id: s.id, peers: peers.map((p) => ({ name: p.name, color: p.color })) }),
  });
  const dom = s.editor.view.dom;
  dom.addEventListener('focus', () => {
    editorFocused.value = true;
    post({ type: 'focus', focused: true });
  });
  dom.addEventListener('blur', () => {
    // A tap on the toolbar doesn't blur (it keeps focus); anything else does.
    setTimeout(() => {
      if (current !== s || s.editor.view.hasFocus()) return;
      editorFocused.value = false;
      post({ type: 'focus', focused: false });
    }, 120);
  });
  // Something to merge, or a new note: hand the result back right away.
  if (cfg.pending?.length || s.dirty) save(s);
  setStatus(s, 'local');
  if (cfg.live) connect(s);
  if (cfg.focus && !cfg.readOnly) {
    const v = s.editor.view;
    v.dispatch(v.state.tr.setSelection(TextSelection.atEnd(v.state.doc)));
    s.editor.focus();
  }
}

// ---------------------------------------------------------------- toolbar actions

const actions: ToolbarActions = {
  exec: (name, args) => {
    current?.editor.exec(name, args);
  },
  pickImage: () => post({ type: 'requestImage' }),
  selectionText: () => {
    const v = current?.editor.view;
    if (!v) return '';
    const { from, to } = v.state.selection;
    return v.state.doc.textBetween(from, to, ' ');
  },
  currentLink: () => {
    const v = current?.editor.view;
    if (!v) return null;
    const link = linkAround(v.state.selection.$from);
    if (!link) return null;
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, link.from, link.to)));
    return { href: link.href, text: v.state.doc.textBetween(link.from, link.to) };
  },
  setLink: (href, text) => {
    current?.editor.exec('link', { href, text });
  },
  insertWiki: (title) => {
    current?.editor.exec('wiki', { title });
  },
  insertFormula: () => {
    const v = current?.editor.view;
    if (!v) return;
    const { $from, empty } = v.state.selection;
    // On an empty line, a formula of its own; inside text, one in the line.
    if (empty && $from.parent.isTextblock && $from.parent.content.size === 0 && $from.depth === 1) current?.editor.exec('mathBlock', { tex: '' });
    else current?.editor.exec('mathInline');
  },
};

function Chrome() {
  return (
    <>
      <Toolbar actions={actions} />
      <Sheets actions={actions} onClose={() => current?.editor.focus()} />
    </>
  );
}

render(<Chrome />, document.getElementById('chrome')!);

// ---------------------------------------------------------------- what the app can call

const api = {
  open,
  close,
  /** Save now (the app is going to the background). */
  flush: () => {
    if (current) save(current);
  },
  /** Changes fetched by the app in the background, for the open note. */
  applyRemote: (id: string, update: string) => {
    if (current?.id === id) Y.applyUpdate(current.doc, fromB64(update), 'remote');
  },
  exec: (name: string, args?: Record<string, unknown>) => actions.exec(name, args),
  insertImage: (src: string, alt = '') => {
    current?.editor.exec('image', { src, alt });
  },
  setReadOnly: (ro: boolean) => {
    readOnly.value = ro;
    current?.editor.setReadOnly(ro);
  },
  setLook: (cfg: Pick<OpenConfig, 'theme' | 'textSize' | 'align'>) => applyLook(cfg),
  setNotes: (titles: string[]) => {
    noteTitles.value = titles;
  },
  /** The app is online again: connect if we should be. */
  reconnect: () => {
    if (current && !current.provider) connect(current);
  },
  /** A note made on the phone now exists on the server: start editing it live. */
  goLive: (id: string, server: string, csrf: string) => {
    if (!current || current.id !== id) return;
    current.cfg = { ...current.cfg, live: true, server, csrf };
    connect(current);
  },
  setSession: (csrf: string) => {
    if (!current) return;
    current.cfg = { ...current.cfg, csrf };
    disconnect(current);
    connect(current);
  },
  focus: () => current?.editor.focus(),
  blur: () => (document.activeElement as HTMLElement | null)?.blur(),
  markdown: () => current?.editor.markdown() ?? '',
  ws: (sid: number, kind: 'open' | 'message' | 'close' | 'error', data?: string | null, code?: number | null, reason?: string | null) =>
    NativeSocket.event(sid, kind, data ?? undefined, code ?? undefined, reason ?? undefined),
};

declare global {
  interface Window {
    DogEar: typeof api;
  }
}

window.DogEar = api;
window.addEventListener('error', (e) => post({ type: 'log', level: 'error', message: `${e.message} (${e.filename}:${e.lineno})` }));
window.addEventListener('unhandledrejection', (e) => post({ type: 'log', level: 'error', message: String(e.reason) }));

if (hasNative()) {
  onNative((fn, args) => {
    const f = (api as unknown as Record<string, (...a: unknown[]) => unknown>)[fn];
    if (typeof f === 'function') f(...args);
    else post({ type: 'log', level: 'warn', message: `No such call: ${fn}` });
  });
  post({ type: 'ready' });
} else void import('./dev').then((m) => m.boot(api));
