import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  Bold,
  BetweenHorizontalStart,
  BetweenVerticalStart,
  Code,
  FileSymlink,
  Highlighter,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Paperclip,
  Plus,
  Quote,
  Redo2,
  Sigma,
  SquareCode,
  Strikethrough,
  Table,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-preact';
import type { ToolbarState } from './commands';

/**
 * The formatting bar for the rich editor on a phone: on top of the keyboard in the Android
 * app and in the web app on small screens. One row of the things used most; "Aa" opens a
 * second row with text styles. Nothing here needs Markdown.
 */

export interface ToolbarActions {
  exec: (name: string, args?: Record<string, unknown>) => void;
  pickImage: () => void;
  selectionText: () => string;
  /** The link the cursor is in, if any. */
  currentLink: () => { href: string; text: string } | null;
  setLink: (href: string, text: string) => void;
  insertWiki: (title: string) => void;
  insertFormula: () => void;
  /** Attach any file (the apps; the web app's picture button already takes any file). */
  pickFile?: () => void;
}

export const toolbarState = signal<ToolbarState | null>(null);
export const editorFocused = signal(false);
export const readOnly = signal(false);
export const noteTitles = signal<string[]>([]);
type Sheet = null | { kind: 'insert' } | { kind: 'link'; href: string; text: string; editing: boolean } | { kind: 'wiki' };
export const sheet = signal<Sheet>(null);

function Btn(props: { label: string; active?: boolean; disabled?: boolean; onPress: () => void; children: ComponentChildren; wide?: boolean }) {
  return (
    <button
      type="button"
      class={`rb-btn${props.active ? ' on' : ''}${props.wide ? ' wide' : ''}`}
      aria-label={props.label}
      aria-pressed={props.active === undefined ? undefined : props.active}
      disabled={props.disabled}
      // Keep the keyboard up and the selection where it is.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  );
}

const Sep = () => <span class="rb-sep" aria-hidden="true" />;

const STYLES: Array<{ key: ToolbarState['block']; label: string; cmd: string; cls: string }> = [
  { key: 'paragraph', label: 'Text', cmd: 'paragraph', cls: 'st-text' },
  { key: 'h1', label: 'Title', cmd: 'h1', cls: 'st-h1' },
  { key: 'h2', label: 'Heading', cmd: 'h2', cls: 'st-h2' },
  { key: 'h3', label: 'Subheading', cmd: 'h3', cls: 'st-h3' },
];

export function Toolbar({ actions }: { actions: ToolbarActions }) {
  const [styles, setStyles] = useState(false);
  const st = toolbarState.value;
  if (!st || readOnly.value || !editorFocused.value) return null;
  const x = (name: string, args?: Record<string, unknown>) => () => actions.exec(name, args);
  return (
    <div class="rich-bar" role="toolbar" aria-label="Formatting">
      {styles && (
        <div class="rb-row rb-styles">
          <Btn label="Bold" active={st.bold} onPress={x('bold')}>
            <Bold size={20} strokeWidth={2.4} />
          </Btn>
          <Btn label="Italic" active={st.italic} onPress={x('italic')}>
            <Italic size={20} />
          </Btn>
          <Btn label="Strikethrough" active={st.strike} onPress={x('strike')}>
            <Strikethrough size={20} />
          </Btn>
          <Btn label="Highlight" active={st.highlight} onPress={x('highlight')}>
            <Highlighter size={20} />
          </Btn>
          <Btn label="Code" active={st.code} onPress={x('code')}>
            <Code size={20} />
          </Btn>
          <Sep />
          {STYLES.map((s) => (
            <button
              key={s.key}
              type="button"
              class={`rb-style ${s.cls}${st.block === s.key ? ' on' : ''}`}
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => actions.exec(s.cmd)}
            >
              {s.label}
            </button>
          ))}
          <Sep />
          <Btn label="Quote" active={st.quote} onPress={x('quote')}>
            <Quote size={20} />
          </Btn>
          <Btn label="Code block" active={st.block === 'code'} onPress={x('codeBlock')}>
            <SquareCode size={20} />
          </Btn>
        </div>
      )}
      {st.table && (
        <div class="rb-row rb-table">
          <span class="rb-caption">Table</span>
          <Btn label="Add a row" wide onPress={x('addRowAfter')}>
            <BetweenHorizontalStart size={18} /> <span>Row</span>
          </Btn>
          <Btn label="Add a column" wide onPress={x('addColumnAfter')}>
            <BetweenVerticalStart size={18} /> <span>Column</span>
          </Btn>
          <Btn label="Delete this row" wide onPress={x('deleteRow')}>
            <Minus size={18} /> <span>Row</span>
          </Btn>
          <Btn label="Delete this column" wide onPress={x('deleteColumn')}>
            <Minus size={18} /> <span>Column</span>
          </Btn>
          <Btn label="Delete the table" onPress={x('deleteTable')}>
            <Trash2 size={18} />
          </Btn>
        </div>
      )}
      <div class="rb-row rb-main">
        <Btn label="Text styles" active={styles} onPress={() => setStyles(!styles)}>
          <Type size={21} />
        </Btn>
        <Sep />
        <Btn label="Checklist" active={st.list === 'task'} onPress={x('task')}>
          <ListChecks size={21} />
        </Btn>
        <Btn label="Bulleted list" active={st.list === 'bullet'} onPress={x('bullet')}>
          <List size={21} />
        </Btn>
        <Btn label="Numbered list" active={st.list === 'ordered'} onPress={x('ordered')}>
          <ListOrdered size={21} />
        </Btn>
        {(st.canOutdent || st.canIndent) && (
          <>
            <Btn label="Move left" disabled={!st.canOutdent} onPress={x('outdent')}>
              <IndentDecrease size={21} />
            </Btn>
            <Btn label="Move right" disabled={!st.canIndent} onPress={x('indent')}>
              <IndentIncrease size={21} />
            </Btn>
          </>
        )}
        <Sep />
        <Btn
          label="Link"
          active={!!st.link}
          onPress={() => {
            const cur = actions.currentLink();
            sheet.value = cur ? { kind: 'link', href: cur.href, text: cur.text, editing: true } : { kind: 'link', href: '', text: actions.selectionText(), editing: false };
          }}
        >
          <Link size={21} />
        </Btn>
        <Btn label="Picture" onPress={actions.pickImage}>
          <ImagePlus size={21} />
        </Btn>
        <Btn label="Formula" active={st.block === 'math'} onPress={actions.insertFormula}>
          <Sigma size={21} />
        </Btn>
        <Btn label="Insert" onPress={() => (sheet.value = { kind: 'insert' })}>
          <Plus size={22} />
        </Btn>
        <Sep />
        <Btn label="Undo" disabled={!st.canUndo} onPress={x('undo')}>
          <Undo2 size={21} />
        </Btn>
        <Btn label="Redo" disabled={!st.canRedo} onPress={x('redo')}>
          <Redo2 size={21} />
        </Btn>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- sheets

function SheetFrame(props: { title: string; onClose: () => void; children: ComponentChildren }) {
  return (
    <div class="rs-scrim" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="rs-sheet" role="dialog" aria-modal="true" aria-label={props.title}>
        <div class="rs-head">
          <h2>{props.title}</h2>
          <button type="button" class="rs-x" aria-label="Close" onClick={props.onClose}>
            <X size={20} />
          </button>
        </div>
        {props.children}
      </div>
    </div>
  );
}

function InsertSheet({ actions, close }: { actions: ToolbarActions; close: () => void }) {
  const run = (fn: () => void) => () => {
    close();
    fn();
  };
  const tiles: Array<{ label: string; icon: ComponentChildren; fn: () => void }> = [
    { label: 'Table', icon: <Table size={24} />, fn: () => actions.exec('table', { rows: 3, cols: 3 }) },
    { label: 'Divider', icon: <Minus size={24} />, fn: () => actions.exec('rule') },
    { label: 'Code block', icon: <SquareCode size={24} />, fn: () => actions.exec('codeBlock') },
    { label: 'Quote', icon: <Quote size={24} />, fn: () => actions.exec('quote') },
    { label: 'Formula', icon: <Sigma size={24} />, fn: () => actions.exec('mathBlock', { tex: '' }) },
    { label: 'Link to a note', icon: <FileSymlink size={24} />, fn: () => (sheet.value = { kind: 'wiki' }) },
    { label: 'Picture', icon: <ImagePlus size={24} />, fn: actions.pickImage },
    ...(actions.pickFile ? [{ label: 'File', icon: <Paperclip size={24} />, fn: actions.pickFile }] : []),
  ];
  return (
    <SheetFrame title="Insert" onClose={close}>
      <div class="rs-tiles">
        {tiles.map((t) => (
          <button key={t.label} type="button" class="rs-tile" onClick={t.label === 'Link to a note' ? t.fn : run(t.fn)}>
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </div>
    </SheetFrame>
  );
}

function LinkSheet({ href: h0, text: t0, editing, actions, close }: { href: string; text: string; editing: boolean; actions: ToolbarActions; close: () => void }) {
  const [href, setHref] = useState(h0);
  const [text, setText] = useState(t0);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const save = () => {
    const url = href.trim();
    if (!url) return;
    const full = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('#') || url.startsWith('/') ? url : /^[^\s/]+\.[^\s/]+/.test(url) ? `https://${url}` : url;
    close();
    actions.setLink(full, text.trim() || full);
  };
  return (
    <SheetFrame title={editing ? 'Edit link' : 'Add a link'} onClose={close}>
      <form
        class="rs-form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <label>
          <span>Web address</span>
          <input ref={ref} type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellcheck={false} placeholder="example.com" value={href} onInput={(e) => setHref(e.currentTarget.value)} />
        </label>
        <label>
          <span>Text to show</span>
          <input type="text" value={text} placeholder="Same as the address" onInput={(e) => setText(e.currentTarget.value)} />
        </label>
        <div class="rs-actions">
          {editing && (
            <button
              type="button"
              class="rs-btn danger"
              onClick={() => {
                close();
                actions.setLink('', text);
              }}
            >
              Remove link
            </button>
          )}
          <span class="rs-grow" />
          <button type="button" class="rs-btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" class="rs-btn primary" disabled={!href.trim()}>
            {editing ? 'Save' : 'Add link'}
          </button>
        </div>
      </form>
    </SheetFrame>
  );
}

function WikiSheet({ actions, close }: { actions: ToolbarActions; close: () => void }) {
  const [q, setQ] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const query = q.trim().toLowerCase();
  const matches = noteTitles.value.filter((t) => !query || t.toLowerCase().includes(query)).slice(0, 40);
  const pick = (title: string) => {
    close();
    actions.insertWiki(title);
  };
  return (
    <SheetFrame title="Link to a note" onClose={close}>
      <div class="rs-form">
        <input
          ref={ref}
          type="search"
          placeholder="Find a note"
          value={q}
          onInput={(e) => setQ(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && q.trim()) pick(matches[0] ?? q.trim());
          }}
        />
      </div>
      <ul class="rs-picks">
        {matches.map((t) => (
          <li key={t}>
            <button type="button" onClick={() => pick(t)}>
              <FileSymlink size={18} />
              <span>{t}</span>
            </button>
          </li>
        ))}
        {query && !matches.some((t) => t.toLowerCase() === query) && (
          <li>
            <button type="button" class="new" onClick={() => pick(q.trim())}>
              <Plus size={18} />
              <span>Link to “{q.trim()}” (a note that doesn’t exist yet)</span>
            </button>
          </li>
        )}
      </ul>
    </SheetFrame>
  );
}

export function Sheets({ actions, onClose }: { actions: ToolbarActions; onClose: () => void }) {
  const s = sheet.value;
  if (!s) return null;
  const close = () => {
    sheet.value = null;
    onClose();
  };
  if (s.kind === 'insert') return <InsertSheet actions={actions} close={close} />;
  if (s.kind === 'link') return <LinkSheet href={s.href} text={s.text} editing={s.editing} actions={actions} close={close} />;
  return <WikiSheet actions={actions} close={close} />;
}
