import type { ComponentType } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { EditorView } from '@codemirror/view';
import {
  ArrowLeft,
  Bold,
  Bookmark,
  ChevronRight,
  Code,
  Copy,
  Download,
  Ellipsis,
  Eye,
  FolderInput,
  Heading,
  Highlighter,
  History,
  ImagePlus,
  Italic,
  Link as LinkIcon,
  List,
  ListChecks,
  ListOrdered,
  ListIndentDecrease,
  ListIndentIncrease,
  PenLine,
  Quote,
  Share2,
  Sigma,
  Strikethrough,
  Trash2,
  Undo2,
  CloudOff,
  Keyboard,
  FileCode2,
  Type,
} from 'lucide-preact';
import { acquire, release, TEXT, type LiveDoc } from '../lib/docs';
import {
  type Note,
  dogears,
  folderLabel,
  folderTrail,
  folders,
  initialSyncDone,
  me,
  notes,
  online,
  personName,
  reachable,
  toast,
} from '../lib/state';
import { listView, mobilePane, openNote, screen, showList, showPane } from '../lib/router';
import { createNote, renameNote, setDogear, trashNote } from '../lib/sync';
import { api, ApiError } from '../lib/api';
import { createEditor, type EditorHandle } from '../editor/setup';
import { cycleHeading, insertLink, insertMath, insertText, listIndent, toggleLinePrefix, toggleTask, toggleWrap, undo } from '../editor/commands';
import { cls, debounce, dirOf, fileUrl, fullTime, modKey, relTime, resolveRelative } from '../lib/util';
import { Avatar, Logo, Spinner, confirmDialog, showMenu } from './ui';
import { openHistory, openMoveDialog, openShareDialog } from './actions';
import { TrashPreview } from './Trash';
import { newNoteIn } from './Sidebar';
import { RichArea, RichPhoneBar, RichSheets, RichToolbar, activeRich, insertSnippets, type RichHooks } from './RichNote';

export const activeView = signal<EditorView | null>(null);
const editorFocused = signal(false);
const MODE_KEY = 'dogear.mode';
const EDITOR_KEY = 'dogear.editor';

/** Which editor to write in: rich text (the default) or the Markdown itself. A per-device choice. */
export const editorKind = signal<'rich' | 'markdown'>(readEditorKind());

function readEditorKind(): 'rich' | 'markdown' {
  try {
    return localStorage.getItem(EDITOR_KEY) === 'markdown' ? 'markdown' : 'rich';
  } catch {
    return 'rich';
  }
}

export function setEditorKind(kind: 'rich' | 'markdown'): void {
  editorKind.value = kind;
  try {
    localStorage.setItem(EDITOR_KEY, kind);
  } catch {
    /* private mode */
  }
}

function nonce(): string | null {
  return document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content ?? null;
}

// ---------------------------------------------------------------- link resolution

export function findByTitle(title: string, from?: Note): Note | undefined {
  const key = title.trim().toLowerCase();
  let best: Note | undefined;
  let score = -1;
  for (const n of notes.value.values()) {
    if (n.title.toLowerCase() !== key) continue;
    const s = from ? (n.spaceId === from.spaceId ? 2 : 0) + (n.folderId === from.folderId ? 1 : 0) : 0;
    if (s > score) {
      best = n;
      score = s;
    }
  }
  return best;
}

function findByPath(spaceId: number, path: string): Note | undefined {
  for (const n of notes.value.values()) if (n.spaceId === spaceId && n.path === path) return n;
  return undefined;
}

function resolveSrc(note: Note, url: string): string | null {
  if (/^https?:\/\//i.test(url)) return url;
  if (/^data:image\//i.test(url)) return url;
  if (/^blob:/i.test(url)) return url;
  const p = resolveRelative(note.path, url);
  return p ? fileUrl(note.spaceId, p) : null;
}

async function followLink(note: Note, kind: 'url' | 'wiki' | 'tag', value: string, newTab = false) {
  if (kind === 'tag') {
    showList({ kind: 'tag', tag: value });
    return;
  }
  if (kind === 'wiki') {
    const target = findByTitle(value, note);
    if (target) return openNote(target.id);
    const folder = folders.value.get(note.folderId);
    if (folder?.access === 'read') return toast(`There's no note called “${value}”.`);
    if (await confirmDialog({ title: `Create “${value}”?`, message: `There's no note with this title yet. It will go in ${folder ? folderLabel(folder) : 'this notebook'}.`, confirm: 'Create note' })) {
      const id = await createNote(note.folderId, { title: value });
      openNote(id);
    }
    return;
  }
  if (/^(https?:|mailto:)/i.test(value)) {
    window.open(value, '_blank', 'noopener,noreferrer');
    return;
  }
  const p = resolveRelative(note.path, value);
  if (!p) return;
  // An attached Markdown file is a file, not a note.
  if (/\.md$/i.test(p) && !/(^|\/)_(attachments|resources)\//i.test(p)) {
    const target = findByPath(note.spaceId, p);
    if (target) return newTab ? window.open(`/n/${target.id}`, '_blank') : openNote(target.id);
    toast("That note doesn't exist (any more).");
    return;
  }
  window.open(fileUrl(note.spaceId, p), '_blank', 'noopener');
}

// ---------------------------------------------------------------- uploads

async function upload(note: Note, files: File[]): Promise<string[]> {
  if (note.local) {
    toast('Pictures and files can be added once this note has reached the server.');
    return [];
  }
  if (!online.value || !reachable.value) {
    toast("You're offline. Pictures and files need a connection.");
    return [];
  }
  const out: string[] = [];
  for (const f of files) {
    const fd = new FormData();
    const name = f.name && f.name !== 'image.png' ? f.name : `pasted-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
    fd.append('file', f, name);
    try {
      const r = await api<{ url: string; name: string; mime: string }>('POST', `/api/notes/${note.id}/attachments`, fd, { timeoutMs: 300_000 });
      out.push(r.mime.startsWith('image/') ? `![${r.name.replace(/\.[^.]+$/, '')}](${r.url})` : `[${r.name}](${r.url})`);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : `Couldn't upload ${f.name}`, { tone: 'error' });
    }
  }
  return out;
}

const richHooks: RichHooks = {
  resolveSrc,
  follow: (note, kind, value) => void followLink(note, kind, value),
  upload,
};

// ---------------------------------------------------------------- pieces

function Crumbs({ note }: { note: Note }) {
  const all = folderTrail(note.folderId);
  // Your own top level only shows when the note lives there.
  const trail = all.length > 1 && all[0].path === '' && all[0].spaceId === me.value?.id ? all.slice(1) : all;
  return (
    <div class="crumbs">
      {trail.map((f, i) => (
        <>
          {i > 0 && <ChevronRight class="sep" aria-hidden="true" />}
          <button key={f.id} onClick={() => showList({ kind: 'folder', id: f.id })}>
            {f.path === '' && f.spaceId === me.value?.id ? 'Unfiled' : folderLabel(f)}
          </button>
        </>
      ))}
    </div>
  );
}

function Presence({ live }: { live: LiveDoc }) {
  const peers = live.peers.value;
  if (!peers.length) return null;
  const names = peers.map((p) => p.name);
  return (
    <div class="presence" aria-live="polite">
      <span class="avatars">
        {peers.slice(0, 4).map((p) => (
          <Avatar key={p.id} person={{ displayName: p.name, color: p.color }} title={`${p.name} is here`} />
        ))}
      </span>
      <span class="presence-names desktop-only">{names.length === 1 ? `${names[0]} is here` : `${names.length} people here`}</span>
    </div>
  );
}

function statusOf(note: Note, live: LiveDoc): { text: string; tone?: 'warn' } {
  const isOnline = online.value && reachable.value;
  if (note.local) return { text: isOnline ? 'Saving…' : 'On this device only' };
  const st = live.status.value;
  if (st === 'gone' || st === 'denied') return { text: '' };
  if (!isOnline || st === 'offline') return { text: live.unsent.value ? 'Offline, kept on this device' : 'Offline' };
  if (st === 'live') return { text: live.peers.value.length ? '' : 'Saved' };
  return { text: 'Connecting…' };
}

function Toolbar({ note, onImage }: { note: Note; onImage: () => void }) {
  const v = () => activeView.value;
  const run = (fn: (view: EditorView) => unknown) => () => {
    const view = v();
    if (view) fn(view);
  };
  if (!note.writable) return null;
  const b = (label: string, Icon: ComponentType<{ size?: number }>, fn: () => void, keys?: string) => (
    <button class="icon-btn" aria-label={label} title={keys ? `${label} (${keys})` : label} onMouseDown={(e) => e.preventDefault()} onClick={fn}>
      <Icon />
    </button>
  );
  const m = modKey();
  return (
    <div class="toolbar desktop-only" role="toolbar" aria-label="Formatting">
      {b('Heading', Heading, run(cycleHeading), `${m}+Alt+H`)}
      {b('Bold', Bold, run((x) => toggleWrap(x, '**')), `${m}+B`)}
      {b('Italic', Italic, run((x) => toggleWrap(x, '*')), `${m}+I`)}
      {b('Strikethrough', Strikethrough, run((x) => toggleWrap(x, '~~')), `${m}+Shift+X`)}
      {b('Highlight', Highlighter, run((x) => toggleWrap(x, '==')), `${m}+Shift+H`)}
      {b('Code', Code, run((x) => toggleWrap(x, '`')), `${m}+E`)}
      <span class="tsep" />
      {b('Bulleted list', List, run((x) => toggleLinePrefix(x, 'bullet')))}
      {b('Numbered list', ListOrdered, run((x) => toggleLinePrefix(x, 'number')))}
      {b('Checklist', ListChecks, run(toggleTask), `${m}+Enter`)}
      {b('Quote', Quote, run((x) => toggleLinePrefix(x, 'quote')))}
      <span class="tsep" />
      {b('Link', LinkIcon, run((x) => insertLink(x)), `${m}+K`)}
      {b('Math', Sigma, run(insertMath), `${m}+Shift+M`)}
      {b('Picture or file', ImagePlus, onImage)}
    </div>
  );
}

function MobileBar({ onImage }: { onImage: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const place = () => {
      const offset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      ref.current?.style.setProperty('--kb-offset', `${-offset}px`);
    };
    place();
    vv.addEventListener('resize', place);
    vv.addEventListener('scroll', place);
    return () => {
      vv.removeEventListener('resize', place);
      vv.removeEventListener('scroll', place);
    };
  }, []);
  const run = (fn: (view: EditorView) => unknown) => (e: Event) => {
    e.preventDefault();
    const view = activeView.value;
    if (view) fn(view);
  };
  const b = (label: string, Icon: ComponentType<{ size?: number }>, fn: (e: Event) => void) => (
    <button class="icon-btn" aria-label={label} onMouseDown={(e) => e.preventDefault()} onTouchStart={(e) => e.preventDefault()} onTouchEnd={fn} onClick={fn}>
      <Icon />
    </button>
  );
  return (
    <div class="mobile-bar mobile-only" ref={ref} role="toolbar" aria-label="Formatting">
      {b('Checklist', ListChecks, run(toggleTask))}
      {b('Bulleted list', List, run((v) => toggleLinePrefix(v, 'bullet')))}
      {b('Bold', Bold, run((v) => toggleWrap(v, '**')))}
      {b('Italic', Italic, run((v) => toggleWrap(v, '*')))}
      {b('Heading', Heading, run(cycleHeading))}
      {b('Link', LinkIcon, run((v) => insertLink(v)))}
      {b('Math', Sigma, run(insertMath))}
      {b('Picture', ImagePlus, (e) => {
        e.preventDefault();
        onImage();
      })}
      {b('Outdent', ListIndentDecrease, run((v) => listIndent(v, true)))}
      {b('Indent', ListIndentIncrease, run((v) => listIndent(v, false)))}
      <span class="grow" />
      {b('Undo', Undo2, run((v) => undo(v)))}
      {b('Done', Keyboard, (e) => {
        e.preventDefault();
        activeView.value?.contentDOM.blur();
      })}
    </div>
  );
}

function TitleField({ note }: { note: Note }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(note.title);
  const focused = useRef(false);
  const commit = useMemo(() => debounce((v: string) => void renameNote(note.id, v), 900), [note.id]);
  useEffect(() => {
    if (!focused.current) setValue(note.title);
  }, [note.title]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  useEffect(() => () => commit.flush(ref.current?.value ?? value), []);
  return (
    <textarea
      ref={ref}
      class="title-input"
      rows={1}
      value={value}
      placeholder="Untitled"
      aria-label="Title"
      readOnly={!note.writable}
      spellcheck
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        if (value.trim() && value !== note.title) commit.flush(value);
        else commit.cancel();
        if (!value.trim()) setValue(note.title);
      }}
      onInput={(e) => {
        const v = (e.target as HTMLTextAreaElement).value.replace(/\n/g, ' ');
        setValue(v);
        if (v.trim()) commit(v);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || (e.key === 'ArrowDown' && (e.target as HTMLTextAreaElement).selectionStart === value.length)) {
          e.preventDefault();
          activeView.value?.focus();
        }
      }}
    />
  );
}

type MarkdownModule = typeof import('../lib/markdown');
let mdModule: MarkdownModule | null = null;

/** The renderer is only needed for reading, so it loads on first use. */
export function useMarkdownModule(): MarkdownModule | null {
  const [mod, setMod] = useState<MarkdownModule | null>(mdModule);
  useEffect(() => {
    if (mod) return;
    void import('../lib/markdown').then((m) => {
      mdModule = m;
      setMod(m);
    });
  }, []);
  return mod;
}

function ReadView({ live, note }: { live: LiveDoc; note: Note }) {
  const ref = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(() => live.doc.getText(TEXT).toString());
  useEffect(() => {
    const ytext = live.doc.getText(TEXT);
    const update = debounce(() => setText(ytext.toString()), 120);
    ytext.observe(update);
    setText(ytext.toString());
    return () => ytext.unobserve(update);
  }, [live]);
  const md = useMarkdownModule();
  const rendered = useMemo(() => (md ? md.renderMarkdown(text) : null), [text, md]);
  useEffect(() => {
    const root = ref.current;
    if (!root || !rendered) return;
    root.innerHTML = rendered.html;
    for (const img of root.querySelectorAll('img')) {
      const src = img.getAttribute('src') ?? '';
      const resolved = resolveSrc(note, src);
      if (resolved) img.src = resolved;
      else img.remove();
      img.loading = 'lazy';
    }
    for (const a of root.querySelectorAll('a')) {
      const wiki = a.getAttribute('data-wiki');
      const href = a.getAttribute('href') ?? '';
      if (!wiki && /^(https?:|mailto:)/i.test(href)) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        continue;
      }
      a.addEventListener('click', (e) => {
        e.preventDefault();
        void followLink(note, wiki ? 'wiki' : 'url', wiki ?? href, e.metaKey || e.ctrlKey);
      });
    }
    for (const box of root.querySelectorAll<HTMLInputElement>('input')) {
      const line = box.getAttribute('data-task-line');
      if (line === null) {
        box.remove();
        continue;
      }
      box.disabled = !note.writable;
      box.addEventListener('change', () => {
        const ytext = live.doc.getText(TEXT);
        const all = ytext.toString();
        const lines = all.split('\n');
        const n = Number(line) + rendered.offsetLines;
        let pos = 0;
        for (let i = 0; i < n && i < lines.length; i++) pos += lines[i].length + 1;
        const m = /^(\s*[-*+]\s+)\[([ xX])\]/.exec(lines[n] ?? '');
        if (!m) return;
        const at = pos + m[1].length + 1;
        live.doc.transact(() => {
          ytext.delete(at, 1);
          ytext.insert(at, m[2] === ' ' ? 'x' : ' ');
        });
      });
    }
    void md?.renderMath(root);
  }, [rendered, note.writable, note.path]);
  return <article class="prose" ref={ref} />;
}

function Backlinks({ note }: { note: Note }) {
  const [items, setItems] = useState<Array<{ id: string; title: string; excerpt: string }>>([]);
  useEffect(() => {
    if (note.local || !online.value) return;
    let stop = false;
    api<Array<{ id: string; title: string; excerpt: string }>>('GET', `/api/notes/${note.id}/backlinks`)
      .then((r) => !stop && setItems(r))
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [note.id, note.title, note.rev]);
  if (!items.length) return null;
  return (
    <section class="backlinks" aria-label="Linked from">
      <h3>Linked from</h3>
      {items.map((b) => (
        <button key={b.id} onClick={() => openNote(b.id)}>
          <strong>{b.title}</strong>
          <span>{b.excerpt}</span>
        </button>
      ))}
    </section>
  );
}

/** "Edited Tuesday by Sam", or "Edited just now" while someone is typing in it. */
function EditedAt({ note, live }: { note: Note; live: LiveDoc }) {
  const typed = live.changedAt.value;
  if (typed > note.updatedMs) return <span title={fullTime(typed)}>Edited {relTime(typed)}</span>;
  const by = note.updatedBy !== null && note.updatedBy !== me.value?.id ? ` by ${personName(note.updatedBy)}` : '';
  return (
    <span title={fullTime(note.updatedMs)}>
      Edited {relTime(note.updatedMs)}
      {by}
    </span>
  );
}

function EditorArea({ live, note }: { live: LiveDoc; note: Note }) {
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<EditorHandle | null>(null);
  const ready = live.ready.value;
  const status = live.status.value;
  const synced = live.synced.value;
  const needsServer = ready && !live.hasLocalCopy && !note.local;
  const isOnline = online.value && reachable.value;
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setWaitedLong(true), 6000);
    return () => clearTimeout(t);
  }, []);
  const blocked = !ready || (needsServer && !synced && (!waitedLong || !isOnline));
  useEffect(() => {
    if (blocked || !host.current || handle.current) return;
    handle.current = createEditor(host.current, {
      doc: live,
      readOnly: !note.writable || status === 'gone' || status === 'denied',
      nonce: nonce(),
      resolveSrc: (url) => resolveSrc(notes.value.get(note.id) ?? note, url),
      open: (kind, value, newTab) => void followLink(notes.value.get(note.id) ?? note, kind, value, newTab),
      titles: () => [...notes.value.values()].map((n) => ({ id: n.id, title: n.title })),
      upload: (files) => upload(notes.value.get(note.id) ?? note, files),
      onFocusChange: (f) => (editorFocused.value = f),
    });
    activeView.value = handle.current.view;
    return undefined;
  }, [blocked]);
  useEffect(
    () => () => {
      if (activeView.value === handle.current?.view) activeView.value = null;
      handle.current?.destroy();
      handle.current = null;
      editorFocused.value = false;
    },
    [],
  );
  useEffect(() => {
    handle.current?.setReadOnly(!note.writable || status === 'gone' || status === 'denied');
  }, [note.writable, status]);
  if (blocked) {
    return (
      <div class="editor-loading">
        {needsServer && !isOnline ? (
          <>
            <CloudOff size={22} aria-hidden="true" />
            <p>This note isn't on this device yet. It opens as soon as you're back online.</p>
          </>
        ) : (
          <Spinner />
        )}
      </div>
    );
  }
  return <div class="editor-host" ref={host} />;
}

function OpenNote({ note }: { note: Note }) {
  const [live] = useState(() => acquire(note.id));
  useEffect(() => () => release(note.id), []);
  const [mode, setMode] = useState<'edit' | 'read'>(() => (!note.writable ? 'read' : ((localStorage.getItem(MODE_KEY) as 'edit' | 'read') ?? 'edit')));
  useEffect(() => {
    if (!note.writable) setMode('read');
  }, [note.writable]);
  const fileInput = useRef<HTMLInputElement>(null);
  const folded = dogears.value.has(note.id);
  const [justFolded, setJustFolded] = useState(false);
  const status = statusOf(note, live);
  const st = live.status.value;
  const peers = live.peers.value;
  const folder = folders.value.get(note.folderId);
  const kind = editorKind.value;

  const toggleFold = () => {
    void setDogear(note.id, !folded);
    setJustFolded(!folded);
    toast(folded ? 'Unfolded.' : 'Dog-eared. Find it under Dog-eared in the sidebar.', { ms: 2500 });
  };

  const download = async () => {
    const text = live.doc.getText(TEXT).toString();
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${note.title}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const remove = async () => {
    await trashNote(note.id);
    toast(`“${note.title}” moved to the trash.`);
    openNote(null, { replace: true });
  };

  const menu = (e: MouseEvent) =>
    showMenu(e, [
      { label: folded ? 'Unfold corner' : 'Dog-ear this note', icon: Bookmark, run: toggleFold },
      {
        label: kind === 'rich' ? 'Edit as Markdown' : 'Edit as rich text',
        icon: kind === 'rich' ? FileCode2 : Type,
        run: () => {
          setEditorKind(kind === 'rich' ? 'markdown' : 'rich');
          setMode('edit');
          localStorage.setItem(MODE_KEY, 'edit');
        },
        hidden: !note.writable,
      },
      { label: 'Version history', icon: History, run: () => openHistory(note.id), hidden: note.local },
      { label: 'Move to…', icon: FolderInput, run: () => openMoveDialog({ kind: 'note', id: note.id }), hidden: !note.writable },
      { label: 'Share notebook…', icon: Share2, run: () => folder && openShareDialog(folder.id), hidden: folder?.access !== 'owner' },
      { label: 'Copy link', icon: Copy, run: () => void navigator.clipboard?.writeText(`${location.origin}/n/${note.id}`).then(() => toast('Link copied. It works for anyone who can see this note.')) },
      { label: 'Download as Markdown', icon: Download, run: () => void download() },
      { divider: true, label: '', run: () => {}, hidden: !note.writable },
      { label: 'Move to trash', icon: Trash2, danger: true, run: () => void remove(), hidden: !note.writable },
    ]);

  const pickImage = () => fileInput.current?.click();

  return (
    <section class="page" aria-label={note.title}>
      <div class="page-head">
        <button class="icon-btn mobile-only" aria-label="Back to notes" onClick={() => (history.state?.pane === 'note' ? history.back() : showPane('list'))}>
          <ArrowLeft />
        </button>
        <Crumbs note={note} />
        <Presence live={live} />
        {status.text && (
          <span class="page-status" data-tone={status.tone}>
            {status.text}
          </span>
        )}
        {note.writable && (
          <button
            class="icon-btn"
            aria-pressed={mode === 'read'}
            aria-label={mode === 'read' ? 'Edit' : 'Read'}
            title={mode === 'read' ? 'Edit' : 'Read'}
            onClick={() => {
              const next = mode === 'read' ? 'edit' : 'read';
              setMode(next);
              localStorage.setItem(MODE_KEY, next);
            }}
          >
            {mode === 'read' ? <PenLine /> : <Eye />}
          </button>
        )}
        <button class="icon-btn" aria-label="Note options" aria-haspopup="menu" onClick={menu}>
          <Ellipsis />
        </button>
        <span style={{ width: '30px' }} aria-hidden="true" />
      </div>
      <button class={cls('fold', justFolded && 'just-folded')} aria-pressed={folded} aria-label={folded ? 'Unfold this corner' : 'Dog-ear this note'} onClick={toggleFold}>
        <span class="fold-tip">{folded ? 'Unfold' : 'Dog-ear'}</span>
      </button>
      <div class="page-body">
        {peers[0] && <span class="page-spine" style={{ '--c': peers[0].color }} aria-hidden="true" />}
        <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column' }} class="page-scroll">
          {st === 'gone' && (
            <div class="banner" role="status">
              <Trash2 aria-hidden="true" />
              This note was moved to the trash or deleted.
              <button class="btn btn-small" onClick={() => showList({ kind: 'trash' })}>
                Open trash
              </button>
            </div>
          )}
          {st === 'denied' && (
            <div class="banner" role="status">
              You no longer have access to this note.
            </div>
          )}
          <div class="title-wrap">
            <TitleField note={note} />
            <div class="note-meta">
              <EditedAt note={note} live={live} />
              {!note.writable && <span>Read only</span>}
              {note.tags.slice(0, 8).map((t) => (
                <button key={t} class="tag-chip" onClick={() => showList({ kind: 'tag', tag: t })}>
                  #{t}
                </button>
              ))}
            </div>
          </div>
          {mode === 'edit' && (kind === 'rich' ? <RichToolbar note={note} onImage={pickImage} /> : <Toolbar note={note} onImage={pickImage} />)}
          {mode !== 'edit' ? (
            <ReadView live={live} note={note} />
          ) : kind === 'rich' ? (
            <RichArea key="rich" live={live} note={note} hooks={richHooks} />
          ) : (
            <EditorArea key="markdown" live={live} note={note} />
          )}
          <Backlinks note={note} />
        </div>
      </div>
      {mode === 'edit' && note.writable && kind === 'markdown' && editorFocused.value && mobilePane.value === 'note' && <MobileBar onImage={pickImage} />}
      {mode === 'edit' && note.writable && kind === 'rich' && mobilePane.value === 'note' && <RichPhoneBar onImage={pickImage} />}
      {mode === 'edit' && kind === 'rich' && <RichSheets onImage={pickImage} />}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const input = e.target as HTMLInputElement;
          const files = [...(input.files ?? [])];
          input.value = '';
          void upload(note, files).then((snips) => {
            if (!snips.length) return;
            const rich = activeRich.value;
            if (kind === 'rich' && rich) return insertSnippets(rich, snips);
            const view = activeView.value;
            if (view) insertText(view, snips.join('\n'));
          });
        }}
      />
    </section>
  );
}

function EmptyPage() {
  const m = modKey();
  return (
    <section class="page">
      <div class="empty-page">
        <div class="stack">
          <Logo size={44} />
          <h2>Pick a note, or start a new one</h2>
          <p>Everything you write is saved as a Markdown file in your notes folder.</p>
          <div class="keys">
            <span>Search and jump</span>
            <kbd>{m} K</kbd>
            <span>New note</span>
            <kbd>{m} Alt N</kbd>
            <span>Bold, italic, link</span>
            <kbd>{m} B / I / K</kbd>
            <span>Tick a checkbox</span>
            <kbd>{m} Enter</kbd>
          </div>
        </div>
      </div>
    </section>
  );
}

export function NotePane() {
  const scr = screen.value;
  const lv = listView.value;
  if (lv.kind === 'trash') return <TrashPreview />;
  const noteId = scr.kind === 'notes' ? scr.noteId : null;
  if (!noteId) return <EmptyPage />;
  const note = notes.value.get(noteId);
  if (!note) {
    return (
      <section class="page">
        <div class="empty-page">
          {initialSyncDone.value ? (
            <div class="stack">
              <h2>This note isn't here</h2>
              <p>It may have been moved to the trash, or it's in a notebook that isn't shared with you any more.</p>
              <button class="btn" onClick={() => openNote(null, { replace: true })}>
                Back to your notes
              </button>
            </div>
          ) : (
            <Spinner />
          )}
        </div>
      </section>
    );
  }
  return <OpenNote key={noteId} note={note} />;
}

void dirOf;
void newNoteIn;
