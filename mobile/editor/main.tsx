import '@fontsource-variable/atkinson-hyperlegible-next';
import '@fontsource-variable/atkinson-hyperlegible-next/wght-italic.css';
import '@fontsource-variable/atkinson-hyperlegible-mono';
import '../../web/src/rich/rich.css';
import '../../web/src/rich/toolbar.css';
import './editor.css';
import { render } from 'preact';
import { effect, signal } from '@preact/signals';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { TextSelection } from 'prosemirror-state';
import { createRichEditor, type RichEditor } from '../../web/src/rich/editor';
import { linkAround } from '../../web/src/rich/commands';
import type { EditorHandle } from '../../web/src/editor/setup';
import { resolveRelative } from '../../web/src/lib/util';
import { NativeSocket, fromB64, hasNative, onNative, post, toB64, uploadThroughApp, uploaded, type ToolbarSnapshot } from './bridge';
import { Sheets, Toolbar, editorFocused, noteTitles, readOnly, sheet, toolbarState, type ToolbarActions } from '../../web/src/rich/toolbar';
import { createReader, type Reader } from './reader';
import { currentMathEdit, onMathEditing } from '../../web/src/rich/mathedit';

/**
 * The note editor inside the apps (Android; iPhone, iPad and Mac). The app hands it a note
 * (its shared-editing state, as stored on the device) and gets the state back as it changes;
 * while online, the editor also edits live with everyone else who has the note open.
 *
 * A note can be written as rich text (the default) or as Markdown, or read as a page.
 */

type Kind = 'rich' | 'markdown';
type Mode = 'edit' | 'read';

export interface Look {
  theme?: 'light' | 'dark';
  textSize?: 'small' | 'normal' | 'large';
  align?: 'left' | 'center';
  width?: 'narrow' | 'wide';
  platform?: 'android' | 'ios' | 'mac';
}

export interface OpenConfig extends Look {
  id: string;
  /** The note's Yjs state, base64. Empty for a note that was just created. */
  state?: string;
  /** Changes fetched in the background since, to merge in. */
  pending?: string[];
  /** Starting text for a new note (shared from another app). */
  text?: string;
  /** The device has changes to this note the server hasn't got yet. */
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
  focus?: boolean;
  /** Rich text (default) or the Markdown itself. */
  kind?: Kind;
  /** Writing (default) or reading. */
  mode?: Mode;
  /** "phone": the formatting bar on the keyboard (default). "none": the app has its own (a Mac's toolbar and menus). */
  toolbar?: 'phone' | 'none';
}

export interface PreviewConfig extends Look {
  text: string;
  spaceId: number;
  notePath: string;
}

const TEXT = 'content';

interface Session {
  id: string;
  cfg: OpenConfig;
  doc: Y.Doc;
  awareness: Awareness;
  kind: Kind;
  mode: Mode;
  rich: RichEditor | null;
  cm: EditorHandle | null;
  reader: Reader | null;
  /** Bumped each time the view is rebuilt (a Markdown editor loading late is dropped). */
  view: number;
  provider: HocuspocusProvider | null;
  socket: HocuspocusProviderWebsocket | null;
  status: string;
  synced: boolean;
  dirty: boolean;
  saveTimer?: ReturnType<typeof setTimeout>;
}

let current: Session | null = null;
let previewing: Reader | null = null;
const mount = document.getElementById('note')!;
const kindSignal = signal<Kind>('rich');
const toolbarMode = signal<'phone' | 'none'>('phone');
type Backlink = { id: string; title: string; excerpt?: string };
const backlinks = signal<Backlink[]>([]);
/** Backlinks that arrived for a note before it was opened here, shown once it is. */
let pendingBacklinks: { id: string; list: Backlink[] } | null = null;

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

// ---------------------------------------------------------------- the Markdown editor (loaded when first used)

type MdModule = typeof import('./markdown') & { createEditor: typeof import('../../web/src/editor/setup').createEditor };
const mdModule = signal<MdModule | null>(null);
let mdLoading: Promise<MdModule> | null = null;

function loadMarkdown(): Promise<MdModule> {
  if (mdModule.value) return Promise.resolve(mdModule.value);
  mdLoading ??= Promise.all([import('./markdown'), import('../../web/src/editor/setup')]).then(([bar, setup]) => {
    const mod = { ...bar, createEditor: setup.createEditor };
    mdModule.value = mod;
    return mod;
  });
  return mdLoading;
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
  // A note that's gone, or that you can't open any more, can't be changed here either.
  if (status === 'gone' || status === 'denied') {
    readOnly.value = true;
    s.rich?.setReadOnly(true);
    s.cm?.setReadOnly(true);
  }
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

// ---------------------------------------------------------------- how it looks

function applyLook(look: Look): void {
  const root = document.documentElement;
  if (look.theme) root.dataset.theme = look.theme;
  if (look.textSize) root.dataset.size = look.textSize;
  if (look.align) root.dataset.align = look.align;
  if (look.width) root.dataset.width = look.width;
  if (look.platform) root.dataset.platform = look.platform;
}

function fileSrc(where: { spaceId: number; notePath: string }, src: string): string | null {
  if (!src) return null;
  if (/^(https?:|data:image\/|blob:)/i.test(src)) return src;
  const m = /^\/api\/files\/(\d+)\/(.+)$/.exec(src);
  if (m) return `/files/${m[1]}/${m[2]}`;
  const rel = resolveRelative(where.notePath, src);
  return rel ? `/files/${where.spaceId}/${rel.split('/').map(encodeURIComponent).join('/')}` : null;
}

// ---------------------------------------------------------------- the view: rich text, Markdown, or reading

function editable(s: Session): boolean {
  return !s.cfg.readOnly && s.status !== 'gone' && s.status !== 'denied';
}

function viewHasFocus(s: Session): boolean {
  return !!(s.rich?.view.hasFocus() || s.cm?.view.hasFocus);
}

function focusChanged(s: Session, focused: boolean): void {
  if (current !== s) return;
  if (focused) {
    editorFocused.value = true;
    post({ type: 'focus', focused: true });
    return;
  }
  // A tap on the formatting bar doesn't blur (it keeps focus); anything else does.
  setTimeout(() => {
    if (current !== s || viewHasFocus(s)) return;
    editorFocused.value = false;
    post({ type: 'focus', focused: false });
  }, 120);
}

/** Pasted or dropped files: uploaded by the app, then pictures go in as pictures and other files as links. */
async function filesFromPage(s: Session, files: File[]): Promise<void> {
  if (!editable(s)) return;
  for (const f of files) {
    const r = await uploadThroughApp(f);
    if (r && current === s) insertFile(r.url, r.name, r.mime);
  }
}

function unmountView(s: Session): void {
  s.view++;
  s.rich?.destroy();
  s.cm?.destroy();
  s.reader?.destroy();
  s.rich = null;
  s.cm = null;
  s.reader = null;
  mount.replaceChildren();
  toolbarState.value = null;
  sheet.value = null;
  if (editorFocused.value) {
    editorFocused.value = false;
    post({ type: 'focus', focused: false });
  }
}

function mountView(s: Session, focus = false): void {
  unmountView(s);
  const seq = s.view;
  const ytext = s.doc.getText(TEXT);
  kindSignal.value = s.kind;
  readOnly.value = !editable(s);
  document.documentElement.dataset.mode = s.mode;
  if (s.mode === 'read') {
    s.reader = createReader(mount, {
      ytext,
      writable: editable(s),
      resolveSrc: (src) => fileSrc(s.cfg, src),
      onLink: (href) => post({ type: 'openLink', href }),
      onWiki: (target) => post({ type: 'openWiki', target }),
    });
    return;
  }
  const host = document.createElement('div');
  host.className = s.kind === 'rich' ? 'rich-host' : 'md-host';
  mount.replaceChildren(host);
  const bottom = toolbarMode.value === 'phone' ? 150 : 60;

  if (s.kind === 'markdown') {
    void loadMarkdown().then((md) => {
      if (current !== s || s.view !== seq) return;
      const cm = md.createEditor(host, {
        doc: { doc: s.doc, awareness: s.awareness },
        readOnly: !editable(s),
        nonce: null,
        placeholder: editable(s) ? 'Start writing' : '',
        scrollMargin: { top: 24, bottom },
        resolveSrc: (src) => fileSrc(s.cfg, src),
        open: (kind, value) => post(kind === 'url' ? { type: 'openLink', href: value } : kind === 'wiki' ? { type: 'openWiki', target: value } : { type: 'openTag', tag: value }),
        titles: () => noteTitles.value.map((t) => ({ id: t, title: t })),
        upload: async (files) => {
          await filesFromPage(s, files);
          return [];
        },
        onFocusChange: (f) => focusChanged(s, f),
        onUpdate: () => {
          if (s.cm) toolbarState.value = md.mdState(s.cm);
        },
      });
      s.cm = cm;
      toolbarState.value = md.mdState(cm);
      if (focus && editable(s)) {
        cm.view.dispatch({ selection: { anchor: cm.view.state.doc.length }, scrollIntoView: true });
        cm.view.focus();
      }
    });
    return;
  }

  const rich = createRichEditor({
    mount: host,
    ytext,
    awareness: s.awareness,
    readOnly: !editable(s),
    placeholder: editable(s) ? 'Start writing' : '',
    // Keep the cursor clear of the formatting bar.
    scrollMargin: { top: 24, bottom, left: 0, right: 0 },
    typeset,
    resolveSrc: (src) => fileSrc(s.cfg, src),
    onLink: (href) => post({ type: 'openLink', href }),
    onWiki: (target) => post({ type: 'openWiki', target }),
    onTag: (tag) => post({ type: 'openTag', tag }),
    onEditLink: (href, text) => (sheet.value = { kind: 'link', href, text, editing: true }),
    onState: (st) => (toolbarState.value = st),
    onPeers: (peers) => post({ type: 'peers', id: s.id, peers: peers.map((p) => ({ name: p.name, color: p.color })) }),
    onFiles: async (files) => {
      await filesFromPage(s, files);
      return [];
    },
  });
  s.rich = rich;
  const dom = rich.view.dom;
  dom.addEventListener('focus', () => focusChanged(s, true));
  dom.addEventListener('blur', () => focusChanged(s, false));
  // With a keyboard: Ctrl/⌘ K adds or edits a link, Ctrl/⌘ Shift M a formula (as on the web).
  dom.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    // Keys typed in a formula are the formula's.
    if ((e.target as Element | null)?.closest?.('.math-node')) return;
    const key = e.key.toLowerCase();
    if (key === 'k' && !e.shiftKey) {
      e.preventDefault();
      openLinkSheet();
    } else if (key === 'm' && e.shiftKey) {
      e.preventDefault();
      actions.insertFormula();
    }
  });
  if (focus && editable(s)) {
    const v = rich.view;
    v.dispatch(v.state.tr.setSelection(TextSelection.atEnd(v.state.doc)));
    rich.focus();
  }
}

// ---------------------------------------------------------------- opening and closing

function close(): void {
  previewing?.destroy();
  previewing = null;
  backlinks.value = [];
  const s = current;
  if (!s) {
    mount.replaceChildren();
    return;
  }
  current = null;
  if (s.saveTimer || s.dirty) save(s);
  disconnect(s);
  unmountView(s);
  s.awareness.destroy();
  s.doc.destroy();
}

function open(cfg: OpenConfig): void {
  close();
  if (pendingBacklinks?.id === cfg.id) backlinks.value = pendingBacklinks.list;
  pendingBacklinks = null;
  applyLook(cfg);
  toolbarMode.value = cfg.toolbar ?? 'phone';
  document.documentElement.dataset.toolbar = toolbarMode.value;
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

  const s: Session = {
    id: cfg.id,
    cfg,
    doc,
    awareness,
    kind: cfg.kind === 'markdown' ? 'markdown' : 'rich',
    mode: cfg.mode === 'read' ? 'read' : 'edit',
    rich: null,
    cm: null,
    reader: null,
    view: 0,
    provider: null,
    socket: null,
    // Not 'local' yet, so the app hears when the note is showing (setStatus below).
    status: 'opening',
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
  // Who else is here (the rich editor reports this itself, with where they are).
  awareness.on('change', () => {
    if (current !== s || s.rich) return;
    const peers: Array<{ name: string; color: string }> = [];
    for (const [client, st] of awareness.getStates()) {
      const u = (st as { user?: { name?: string; color?: string } }).user;
      if (client !== doc.clientID && u?.name) peers.push({ name: u.name, color: u.color ?? '#c2410c' });
    }
    post({ type: 'peers', id: s.id, peers });
  });

  mountView(s, !!cfg.focus);
  // Something to merge, or a new note: hand the result back right away.
  if (cfg.pending?.length || s.dirty) save(s);
  setStatus(s, 'local');
  if (cfg.live) connect(s);
}

/** Shows text that isn't a live note (a note in the trash), as a page. */
function preview(cfg: PreviewConfig): void {
  close();
  pendingBacklinks = null;
  applyLook(cfg);
  readOnly.value = true;
  document.documentElement.dataset.mode = 'read';
  previewing = createReader(mount, {
    text: cfg.text,
    writable: false,
    resolveSrc: (src) => fileSrc(cfg, src),
    onLink: (href) => post({ type: 'openLink', href }),
    onWiki: (target) => post({ type: 'openWiki', target }),
  });
}

// ---------------------------------------------------------------- toolbar actions

function exec(name: string, args?: Record<string, unknown>): boolean {
  const s = current;
  if (!s || !editable(s)) return false;
  if (s.rich) return s.rich.exec(name, args);
  if (s.cm && mdModule.value) return mdModule.value.mdExec(s.cm, name, args);
  return false;
}

function insertFile(url: string, name: string, mime = ''): void {
  const label = name.replace(/\.[^.]+$/, '');
  if (mime.startsWith('image/') || (!mime && /\.(png|jpe?g|gif|webp|svg|avif|heic)$/i.test(name))) exec('image', { src: url, alt: label });
  else exec('link', { href: url, text: name });
}

function openLinkSheet(): void {
  const cur = actions.currentLink();
  sheet.value = cur ? { kind: 'link', href: cur.href, text: cur.text, editing: true } : { kind: 'link', href: '', text: actions.selectionText(), editing: false };
}

const actions: ToolbarActions = {
  exec: (name, args) => {
    exec(name, args);
  },
  pickImage: () => post({ type: 'requestImage' }),
  pickFile: () => post({ type: 'requestFile' }),
  selectionText: () => {
    const s = current;
    if (s?.rich) {
      const { from, to } = s.rich.view.state.selection;
      return s.rich.view.state.doc.textBetween(from, to, ' ');
    }
    if (s?.cm) {
      const r = s.cm.view.state.selection.main;
      return s.cm.view.state.sliceDoc(r.from, r.to);
    }
    return '';
  },
  currentLink: () => {
    const s = current;
    if (s?.rich) {
      const v = s.rich.view;
      const link = linkAround(v.state.selection.$from);
      if (!link) return null;
      v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, link.from, link.to)));
      return { href: link.href, text: v.state.doc.textBetween(link.from, link.to) };
    }
    if (s?.cm && mdModule.value) {
      const l = mdModule.value.linkAt(s.cm.view);
      return l ? { href: l.href, text: l.text } : null;
    }
    return null;
  },
  setLink: (href, text) => {
    exec('link', { href, text });
  },
  insertWiki: (title) => {
    exec('wiki', { title });
  },
  insertFormula: () => {
    const s = current;
    if (s?.cm) {
      exec('mathInline');
      return;
    }
    const v = s?.rich?.view;
    if (!v) return;
    const { $from, empty } = v.state.selection;
    // On an empty line, a formula of its own; inside text, one in the line.
    if (empty && $from.parent.isTextblock && $from.parent.content.size === 0 && $from.depth === 1) exec('mathBlock', { tex: '' });
    else exec('mathInline');
  },
};

function focusEditor(): void {
  const s = current;
  if (s?.rich) s.rich.focus();
  else s?.cm?.view.focus();
}

function Backlinks() {
  const list = backlinks.value;
  if (!list.length) return null;
  return (
    <section class="backlinks" aria-label="Linked from">
      <h3>Linked from</h3>
      {list.map((b) => (
        <button key={b.id} type="button" onClick={() => post({ type: 'openNote', id: b.id })}>
          <strong>{b.title}</strong>
          {b.excerpt && <span>{b.excerpt}</span>}
        </button>
      ))}
    </section>
  );
}

function Chrome() {
  const md = mdModule.value;
  const phone = toolbarMode.value === 'phone';
  return (
    <>
      {phone && (kindSignal.value === 'markdown' ? md && <md.MarkdownBar actions={actions} /> : <Toolbar actions={actions} />)}
      <Sheets actions={actions} onClose={focusEditor} />
    </>
  );
}

render(<Chrome />, document.getElementById('chrome')!);
onMathEditing((editing) => post({ type: 'formula', editing }));
render(<Backlinks />, document.getElementById('backlinks')!);

// The app's own toolbar (a Mac's) shows what's on at the cursor.
let toolbarTimer: ReturnType<typeof setTimeout> | undefined;
effect(() => {
  const st = toolbarState.value;
  const focused = editorFocused.value;
  if (toolbarMode.value !== 'none') return;
  if (toolbarTimer) clearTimeout(toolbarTimer);
  toolbarTimer = setTimeout(() => {
    const snap: ToolbarSnapshot | null = st && focused ? { ...st, link: !!st.link, list: st.list } : null;
    post({ type: 'toolbar', state: snap });
  }, 40);
});

// Where the keyboard covers the page without the page being made smaller (iOS), the bar sits above it.
const vv = window.visualViewport;
if (vv) {
  const place = () => {
    const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty('--kb', `${Math.round(covered)}px`);
  };
  vv.addEventListener('resize', place);
  vv.addEventListener('scroll', place);
  place();
}

// ---------------------------------------------------------------- what the app can call

const api = {
  open,
  close,
  preview,
  /** Save now (the app is going to the background). */
  flush: () => {
    if (current) save(current);
  },
  /** Changes fetched by the app in the background, for the open note. */
  applyRemote: (id: string, update: string) => {
    if (current?.id === id) Y.applyUpdate(current.doc, fromB64(update), 'remote');
  },
  exec: (name: string, args?: Record<string, unknown>) => {
    if (name === 'linkSheet') openLinkSheet();
    else if (name === 'wikiSheet') sheet.value = { kind: 'wiki' };
    else if (name === 'insertSheet') sheet.value = { kind: 'insert' };
    else if (name === 'formula') actions.insertFormula();
    // Back (Android): done with the formula being edited, keyboard down.
    else if (name === 'formulaDone') currentMathEdit()?.done('after', false);
    else exec(name, args);
  },
  insertImage: (src: string, alt = '') => {
    exec('image', { src, alt });
  },
  /** A file the app uploaded: a picture goes in as a picture, anything else as a link to it. */
  insertFile: (url: string, name: string, mime?: string) => insertFile(url, name, mime ?? ''),
  uploaded: (rid: number, result: { url: string; name: string; mime: string } | null) => uploaded(rid, result),
  setReadOnly: (ro: boolean) => {
    const s = current;
    if (!s) return;
    s.cfg = { ...s.cfg, readOnly: ro };
    readOnly.value = !editable(s);
    if (s.reader) mountView(s);
    s.rich?.setReadOnly(!editable(s));
    s.cm?.setReadOnly(!editable(s));
  },
  /** Rich text or Markdown. */
  setKind: (kind: Kind) => {
    const s = current;
    if (!s || s.kind === kind) return;
    const hadFocus = viewHasFocus(s);
    s.kind = kind;
    if (s.mode === 'edit') mountView(s, hadFocus);
  },
  /** Writing or reading. */
  setMode: (mode: Mode) => {
    const s = current;
    if (!s || s.mode === mode) return;
    s.mode = mode;
    mountView(s, false);
  },
  setLook: (look: Look) => applyLook(look),
  setNotes: (titles: string[]) => {
    noteTitles.value = titles;
  },
  /** Notes that link here, shown under the note. `id` is the note they're for: they can arrive
   * before that note is open here, and are kept until it is. */
  setBacklinks: (list: Backlink[], id?: string | null) => {
    const items = Array.isArray(list) ? list : [];
    if (id && current?.id !== id) {
      pendingBacklinks = { id, list: items };
      return;
    }
    backlinks.value = items;
  },
  /** The app is online again: connect if we should be. */
  reconnect: () => {
    if (current && !current.provider) connect(current);
  },
  /** A note made on the device now exists on the server: start editing it live. */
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
  focus: focusEditor,
  blur: () => (document.activeElement as HTMLElement | null)?.blur(),
  markdown: () => current?.doc.getText(TEXT).toString() ?? '',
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

// The note's fonts load now, while the page waits for a note, so it isn't drawn first in
// another font and redrawn when they arrive.
if ('fonts' in document) {
  for (const f of ['400 1em "Atkinson Hyperlegible Next Variable"', '700 1em "Atkinson Hyperlegible Next Variable"', 'italic 400 1em "Atkinson Hyperlegible Next Variable"', '400 1em "Atkinson Hyperlegible Mono Variable"']) {
    void document.fonts.load(f).catch(() => undefined);
  }
}

if (hasNative()) {
  onNative((fn, args) => {
    const f = (api as unknown as Record<string, (...a: unknown[]) => unknown>)[fn];
    if (typeof f === 'function') f(...args);
    else post({ type: 'log', level: 'warn', message: `No such call: ${fn}` });
  });
  post({ type: 'ready' });
} else void import('./dev').then((m) => m.boot(api));
