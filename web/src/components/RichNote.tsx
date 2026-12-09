import type { ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import {
  Bold,
  Code,
  Highlighter,
  ImagePlus,
  Italic,
  Link as LinkIcon,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Sigma,
  SquareCode,
  Strikethrough,
  Table,
  CloudOff,
  ChevronDown,
  FileSymlink,
  Heading1,
  Heading2,
  Heading3,
  Pilcrow,
} from 'lucide-preact';
import { createRichEditor, type RichEditor } from '../rich/editor';
import { linkAround } from '../rich/commands';
import { Sheets, Toolbar as PhoneBar, editorFocused, noteTitles, readOnly, sheet, toolbarState, type ToolbarActions } from '../rich/toolbar';
import '../rich/rich.css';
import '../rich/toolbar.css';
import { TEXT, type LiveDoc } from '../lib/docs';
import { notes, online, reachable, type Note } from '../lib/state';
import { cls, modKey } from '../lib/util';
import { Spinner, showMenu } from './ui';

/**
 * Rich-text editing in the web app: the same editor as the Android app, on the note's live
 * shared text (so it works alongside someone editing the Markdown elsewhere).
 */

export const activeRich = signal<RichEditor | null>(null);

let katexMod: typeof import('../lib/katex') | null = null;
function typeset(el: HTMLElement, tex: string, display: boolean): void {
  if (katexMod) {
    katexMod.typesetInto(el, tex, display);
    return;
  }
  el.textContent = tex;
  void import('../lib/katex').then((m) => {
    katexMod = m;
    m.typesetInto(el, tex, display);
  });
}

export interface RichHooks {
  resolveSrc: (note: Note, url: string) => string | null;
  follow: (note: Note, kind: 'url' | 'wiki' | 'tag', value: string) => void;
  upload: (note: Note, files: File[]) => Promise<string[]>;
}

/** Uploaded files come back as Markdown snippets; in the rich editor they become pictures and links. */
export function insertSnippets(ed: RichEditor, snips: string[]): void {
  for (const s of snips) {
    const img = /^!\[([^\]]*)\]\((.+)\)$/.exec(s);
    const link = /^\[([^\]]*)\]\((.+)\)$/.exec(s);
    if (img) ed.exec('image', { src: img[2], alt: img[1] });
    else if (link) ed.exec('link', { href: link[2], text: link[1] });
  }
}

/** The link sheet: edits the link the cursor is in, or makes one from the selected text. */
function openLinkSheet(actions: ToolbarActions): void {
  const cur = actions.currentLink();
  sheet.value = cur
    ? { kind: 'link', href: cur.href, text: cur.text, editing: true }
    : { kind: 'link', href: '', text: actions.selectionText(), editing: false };
}

export function richActions(onImage: () => void): ToolbarActions {
  const view = () => activeRich.value?.view;
  return {
    exec: (name, args) => {
      activeRich.value?.exec(name, args);
    },
    pickImage: onImage,
    selectionText: () => {
      const v = view();
      if (!v) return '';
      const { from, to } = v.state.selection;
      return v.state.doc.textBetween(from, to, ' ');
    },
    currentLink: () => {
      const v = view();
      if (!v) return null;
      const link = linkAround(v.state.selection.$from);
      return link ? { href: link.href, text: v.state.doc.textBetween(link.from, link.to) } : null;
    },
    setLink: (href, text) => {
      activeRich.value?.exec('link', { href, text });
    },
    insertWiki: (title) => {
      activeRich.value?.exec('wiki', { title });
    },
    insertFormula: () => {
      const v = view();
      if (!v) return;
      const { $from, empty } = v.state.selection;
      if (empty && $from.parent.isTextblock && $from.parent.content.size === 0 && $from.depth === 1) activeRich.value?.exec('mathBlock', { tex: '' });
      else activeRich.value?.exec('mathInline');
    },
  };
}

const BLOCK_LABEL: Record<string, string> = {
  paragraph: 'Text',
  h1: 'Title',
  h2: 'Heading',
  h3: 'Subheading',
  h4: 'Heading 4',
  h5: 'Heading 5',
  h6: 'Heading 6',
  code: 'Code block',
  math: 'Formula',
  other: 'Text',
};

/** The formatting row above the note on a wide screen. */
export function RichToolbar({ note, onImage }: { note: Note; onImage: () => void }) {
  const st = toolbarState.value;
  const actions = richActions(onImage);
  if (!note.writable) return null;
  const m = modKey();
  const b = (label: string, Icon: ComponentType<{ size?: number }>, fn: () => void, on?: boolean, keys?: string) => (
    <button
      class="icon-btn"
      aria-label={label}
      aria-pressed={on === undefined ? undefined : on}
      title={keys ? `${label} (${keys})` : label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={fn}
    >
      <Icon />
    </button>
  );
  const block = st?.block ?? 'paragraph';
  const styles = (e: MouseEvent) =>
    showMenu(
      e,
      [
        { label: 'Text', icon: Pilcrow, run: () => actions.exec('paragraph') },
        { label: 'Title', icon: Heading1, run: () => actions.exec('h1') },
        { label: 'Heading', icon: Heading2, run: () => actions.exec('h2') },
        { label: 'Subheading', icon: Heading3, run: () => actions.exec('h3') },
      ],
      { alignLeft: true },
    );
  return (
    <div class="toolbar rich-toolbar desktop-only" role="toolbar" aria-label="Formatting">
      <button
        class="style-pick"
        aria-haspopup="menu"
        aria-label={`Text style: ${BLOCK_LABEL[block] ?? 'Text'}`}
        title={`Text style (${m}+Alt+0 to 3)`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={styles}
      >
        {BLOCK_LABEL[block] ?? 'Text'}
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <span class="tsep" />
      {b('Bold', Bold, () => actions.exec('bold'), !!st?.bold, `${m}+B`)}
      {b('Italic', Italic, () => actions.exec('italic'), !!st?.italic, `${m}+I`)}
      {b('Strikethrough', Strikethrough, () => actions.exec('strike'), !!st?.strike, `${m}+Shift+X`)}
      {b('Highlight', Highlighter, () => actions.exec('highlight'), !!st?.highlight, `${m}+Shift+H`)}
      {b('Code', Code, () => actions.exec('code'), !!st?.code, `${m}+E`)}
      <span class="tsep" />
      {b('Checklist', ListChecks, () => actions.exec('task'), st?.list === 'task', `${m}+Shift+9`)}
      {b('Bulleted list', List, () => actions.exec('bullet'), st?.list === 'bullet', `${m}+Shift+8`)}
      {b('Numbered list', ListOrdered, () => actions.exec('ordered'), st?.list === 'ordered', `${m}+Shift+7`)}
      {b('Quote', Quote, () => actions.exec('quote'), !!st?.quote)}
      {b('Code block', SquareCode, () => actions.exec('codeBlock'), block === 'code')}
      <span class="tsep" />
      {b('Link', LinkIcon, () => openLinkSheet(actions), !!st?.link, `${m}+K`)}
      {b('Link to a note', FileSymlink, () => (sheet.value = { kind: 'wiki' }))}
      {b('Formula', Sigma, actions.insertFormula, block === 'math', `${m}+Shift+M`)}
      {b('Table', Table, () => actions.exec('table', { rows: 3, cols: 3 }), !!st?.table)}
      {b('Divider', Minus, () => actions.exec('rule'))}
      {b('Picture or file', ImagePlus, onImage)}
    </div>
  );
}

/**
 * The phone bar (as in the Android app), kept on top of the keyboard. Browsers that don't
 * resize the page for the keyboard (Safari) get its height as --kb, which the bar and the
 * sheets move up by.
 */
export function RichPhoneBar({ onImage }: { onImage: () => void }) {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const place = () => root.style.setProperty('--kb', `${Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))}px`);
    place();
    vv.addEventListener('resize', place);
    vv.addEventListener('scroll', place);
    return () => {
      vv.removeEventListener('resize', place);
      vv.removeEventListener('scroll', place);
      root.style.removeProperty('--kb');
    };
  }, []);
  return (
    <div class="mobile-only">
      <PhoneBar actions={richActions(onImage)} />
    </div>
  );
}

export function RichSheets({ onImage }: { onImage: () => void }) {
  return <Sheets actions={richActions(onImage)} onClose={() => activeRich.value?.focus()} />;
}

/** The note itself, in the rich editor. */
export function RichArea({ live, note, hooks }: { live: LiveDoc; note: Note; hooks: RichHooks }) {
  const host = useRef<HTMLDivElement>(null);
  const ed = useRef<RichEditor | null>(null);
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
  const ro = !note.writable || status === 'gone' || status === 'denied';

  useEffect(() => {
    if (blocked || !host.current || ed.current) return;
    const current = () => notes.value.get(note.id) ?? note;
    const editor = createRichEditor({
      mount: host.current,
      ytext: live.doc.getText(TEXT),
      awareness: live.awareness,
      readOnly: ro,
      placeholder: 'Start writing',
      // Keep the cursor clear of the page header and, on a phone, the formatting bar.
      scrollMargin: { top: 64, bottom: 120, left: 8, right: 8 },
      typeset,
      resolveSrc: (src) => hooks.resolveSrc(current(), src),
      onLink: (href) => hooks.follow(current(), 'url', href),
      onWiki: (target) => hooks.follow(current(), 'wiki', target),
      onTag: (tag) => hooks.follow(current(), 'tag', tag),
      onEditLink: (href, text) => (sheet.value = { kind: 'link', href, text, editing: true }),
      onState: (s) => (toolbarState.value = s),
      // Pictures go in as pictures, other files as links to them, in the order they came.
      onFiles: async (files) => {
        insertSnippets(editor, await hooks.upload(current(), files));
        return [];
      },
    });
    const dom = editor.view.dom;
    // As in the Markdown editor: Ctrl K adds a link (instead of opening search), Ctrl Shift M a formula.
    dom.addEventListener('keydown', (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      // Keys typed in a formula are the formula's.
      if ((e.target as Element | null)?.closest?.('.math-node')) return;
      const key = e.key.toLowerCase();
      if (key === 'k' && !e.shiftKey) {
        e.preventDefault();
        openLinkSheet(richActions(() => {}));
      } else if (key === 'm' && e.shiftKey) {
        e.preventDefault();
        richActions(() => {}).insertFormula();
      }
    });
    dom.addEventListener('focus', () => (editorFocused.value = true));
    dom.addEventListener('blur', () =>
      setTimeout(() => {
        if (!editor.view.hasFocus()) editorFocused.value = false;
      }, 120),
    );
    readOnly.value = ro;
    ed.current = editor;
    activeRich.value = editor;
    return undefined;
  }, [blocked]);

  // For "Link to a note".
  const all = notes.value;
  useEffect(() => {
    noteTitles.value = [...all.values()].filter((n) => n.id !== note.id).map((n) => n.title);
  }, [all]);

  useEffect(
    () => () => {
      if (activeRich.value === ed.current) activeRich.value = null;
      ed.current?.destroy();
      ed.current = null;
      editorFocused.value = false;
      toolbarState.value = null;
      sheet.value = null;
    },
    [],
  );

  useEffect(() => {
    ed.current?.setReadOnly(ro);
    readOnly.value = ro;
  }, [ro]);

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
  return <div class={cls('rich-host', 'rich-editor-host')} ref={host} />;
}
