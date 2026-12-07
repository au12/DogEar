import { useState } from 'preact/hooks';
import { EditorSelection } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import {
  Bold,
  Code,
  Highlighter,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Plus,
  Quote,
  Redo2,
  Sigma,
  SquareCode,
  Strikethrough,
  Type,
  Undo2,
} from 'lucide-preact';
import type { EditorHandle } from '../../web/src/editor/setup';
import { insertMath, insertText, listIndent, redo, setHeading, toggleLinePrefix, toggleWrap, undo } from '../../web/src/editor/commands';
import type { ToolbarState } from '../../web/src/rich/commands';
import { editorFocused, readOnly, sheet, toolbarState, type ToolbarActions } from '../../web/src/rich/toolbar';

/**
 * Writing the Markdown itself (the "Edit as Markdown" choice): the same formatting bar as the
 * rich editor, driving the Markdown editor with the commands the web app uses.
 */

const WRAP: Record<string, string> = { bold: '**', italic: '*', strike: '~~', highlight: '==', code: '`' };

/** The Markdown link the cursor is in, on its line. */
export function linkAt(view: EditorView): { from: number; to: number; href: string; text: string } | null {
  const { state } = view;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  const re = /(!?)\[([^\]\n]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/g;
  for (let m = re.exec(line.text); m; m = re.exec(line.text)) {
    if (m[1]) continue;
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (head >= from && head <= to) return { from, to, href: m[3], text: m[2] };
  }
  return null;
}

/** A link's address as Markdown needs it: no spaces or brackets that would end it early. */
function dest(url: string): string {
  return url.replace(/[()<>\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

function replaceSelection(view: EditorView, insert: string, cursorOffset = insert.length): void {
  const r = view.state.selection.main;
  view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: EditorSelection.cursor(r.from + cursorOffset), scrollIntoView: true, userEvent: 'input.format' });
  view.focus();
}

/** A block of its own: on the current line if it's empty, else after it. */
function insertBlock(view: EditorView, text: string, cursorInBlock: number): void {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const blank = line.text.trim() === '';
  const before = blank ? (line.number > 1 && state.doc.line(line.number - 1).text.trim() !== '' ? '\n' : '') : '\n\n';
  const at = blank ? line.from : line.to;
  const insert = `${before}${text}\n`;
  view.dispatch({
    changes: { from: at, to: blank ? line.to : at, insert },
    selection: EditorSelection.cursor(at + before.length + cursorInBlock),
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  view.focus();
}

function codeBlock(view: EditorView): void {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) {
    const from = state.doc.lineAt(sel.from).from;
    const to = state.doc.lineAt(sel.to).to;
    const body = state.sliceDoc(from, to);
    view.dispatch({ changes: { from, to, insert: `\`\`\`\n${body}\n\`\`\`` }, selection: EditorSelection.cursor(from + 4), userEvent: 'input.format' });
    view.focus();
    return;
  }
  insertBlock(view, '```\n\n```', 4);
}

/** Runs a formatting command by the rich editor's name for it. */
export function mdExec(h: EditorHandle, name: string, args: Record<string, unknown> = {}): boolean {
  const view = h.view;
  if (view.state.readOnly) return false;
  if (WRAP[name]) return toggleWrap(view, WRAP[name]);
  switch (name) {
    case 'paragraph':
      setHeading(view, 0);
      view.focus();
      return true;
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const level = Number(name.slice(1));
      const l = view.state.doc.lineAt(view.state.selection.main.head);
      const m = /^(#{1,6})\s+/.exec(l.text);
      setHeading(view, m && m[1].length === level ? 0 : level);
      view.focus();
      return true;
    }
    case 'task':
      return toggleLinePrefix(view, 'task');
    case 'bullet':
      return toggleLinePrefix(view, 'bullet');
    case 'ordered':
      return toggleLinePrefix(view, 'number');
    case 'quote':
      return toggleLinePrefix(view, 'quote');
    case 'indent':
      return listIndent(view, false);
    case 'outdent':
      return listIndent(view, true);
    case 'codeBlock':
      codeBlock(view);
      return true;
    case 'rule':
      insertBlock(view, '---', 4);
      return true;
    case 'table': {
      const cols = Math.max(1, Math.min(8, Number(args.cols) || 3));
      const rows = Math.max(1, Math.min(20, Number(args.rows) || 3));
      const cell = (i: number) => `Column ${i + 1}`;
      const head = `| ${Array.from({ length: cols }, (_, i) => cell(i)).join(' | ')} |`;
      const rule = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
      const body = Array.from({ length: rows - 1 }, () => `| ${Array.from({ length: cols }, () => '   ').join(' | ')} |`);
      insertBlock(view, [head, rule, ...body].join('\n'), 2);
      return true;
    }
    case 'mathBlock':
      insertBlock(view, `$$\n${String(args.tex ?? '')}\n$$`, 3);
      return true;
    case 'mathInline':
      return insertMath(view);
    case 'link': {
      const href = String(args.href ?? '').trim();
      const text = String(args.text ?? '');
      const cur = linkAt(view);
      const label = text || cur?.text || href;
      const insert = href ? `[${label.replace(/[[\]]/g, '\\$&')}](${dest(href)})` : label;
      if (cur) view.dispatch({ selection: EditorSelection.range(cur.from, cur.to) });
      replaceSelection(view, insert);
      return true;
    }
    case 'wiki':
      replaceSelection(view, `[[${String(args.title ?? '')}]]`);
      return true;
    case 'image': {
      const alt = String(args.alt ?? '').replace(/[[\]]/g, '');
      const src = dest(String(args.src ?? ''));
      const r = view.state.selection.main;
      const line = view.state.doc.lineAt(r.from);
      const own = line.text.trim() === '' ? '' : '\n';
      insertText(view, `${own}![${alt}](${src})\n`);
      view.focus();
      return true;
    }
    case 'undo':
      return undo(view);
    case 'redo':
      return redo(view);
    default:
      return false;
  }
}

/** What's on at the cursor, for the formatting bar (as the rich editor reports it). */
export function mdState(h: EditorHandle): ToolbarState {
  const { state } = h.view;
  const head = state.selection.main.head;
  const names = new Set<string>();
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(head, -1); n; n = n.parent) names.add(n.name);
  const line = state.doc.lineAt(head).text;
  const heading = /^(#{1,6})\s/.exec(line);
  const list = /^\s*[-*+]\s+\[[ xX]\]/.test(line) ? 'task' : /^\s*[-*+]\s/.test(line) ? 'bullet' : /^\s*\d+[.)]\s/.test(line) ? 'ordered' : null;
  const block: ToolbarState['block'] = heading
    ? (`h${heading[1].length}` as ToolbarState['block'])
    : names.has('FencedCode') || names.has('CodeBlock')
      ? 'code'
      : names.has('BlockMath')
        ? 'math'
        : 'paragraph';
  return {
    bold: names.has('StrongEmphasis'),
    italic: names.has('Emphasis'),
    strike: names.has('Strikethrough'),
    highlight: names.has('Highlight'),
    code: names.has('InlineCode'),
    link: linkAt(h.view)?.href ?? null,
    block,
    list,
    quote: names.has('Blockquote') || /^\s*>/.test(line),
    table: names.has('Table'),
    canIndent: !!list,
    canOutdent: !!list && /^\s+/.test(line),
    canUndo: h.undoManager.undoStack.length > 0,
    canRedo: h.undoManager.redoStack.length > 0,
  };
}

/** The bar on the keyboard while writing Markdown. */
export function MarkdownBar({ actions }: { actions: ToolbarActions }) {
  const [styles, setStyles] = useState(false);
  const st = toolbarState.value;
  if (!st || readOnly.value || !editorFocused.value) return null;
  const x = (name: string) => () => actions.exec(name);
  const btn = (label: string, on: boolean | undefined, fn: () => void, icon: preact.ComponentChildren, disabled = false) => (
    <button
      type="button"
      class={`rb-btn${on ? ' on' : ''}`}
      aria-label={label}
      aria-pressed={on === undefined ? undefined : on}
      disabled={disabled}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={fn}
    >
      {icon}
    </button>
  );
  const sep = <span class="rb-sep" aria-hidden="true" />;
  return (
    <div class="rich-bar" role="toolbar" aria-label="Formatting">
      {styles && (
        <div class="rb-row rb-styles">
          {btn('Bold', st.bold, x('bold'), <Bold size={20} strokeWidth={2.4} />)}
          {btn('Italic', st.italic, x('italic'), <Italic size={20} />)}
          {btn('Strikethrough', st.strike, x('strike'), <Strikethrough size={20} />)}
          {btn('Highlight', st.highlight, x('highlight'), <Highlighter size={20} />)}
          {btn('Code', st.code, x('code'), <Code size={20} />)}
          {sep}
          {(
            [
              ['paragraph', 'Text', 'st-text'],
              ['h1', 'Title', 'st-h1'],
              ['h2', 'Heading', 'st-h2'],
              ['h3', 'Subheading', 'st-h3'],
            ] as const
          ).map(([key, label, cls]) => (
            <button
              key={key}
              type="button"
              class={`rb-style ${cls}${st.block === key ? ' on' : ''}`}
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={x(key)}
            >
              {label}
            </button>
          ))}
          {sep}
          {btn('Quote', st.quote, x('quote'), <Quote size={20} />)}
          {btn('Code block', st.block === 'code', x('codeBlock'), <SquareCode size={20} />)}
        </div>
      )}
      <div class="rb-row rb-main">
        {btn('Text styles', styles, () => setStyles(!styles), <Type size={21} />)}
        {sep}
        {btn('Checklist', st.list === 'task', x('task'), <ListChecks size={21} />)}
        {btn('Bulleted list', st.list === 'bullet', x('bullet'), <List size={21} />)}
        {btn('Numbered list', st.list === 'ordered', x('ordered'), <ListOrdered size={21} />)}
        {st.list && (
          <>
            {btn('Move left', undefined, x('outdent'), <IndentDecrease size={21} />, !st.canOutdent)}
            {btn('Move right', undefined, x('indent'), <IndentIncrease size={21} />)}
          </>
        )}
        {sep}
        {btn(
          'Link',
          !!st.link,
          () => {
            const cur = actions.currentLink();
            sheet.value = cur ? { kind: 'link', href: cur.href, text: cur.text, editing: true } : { kind: 'link', href: '', text: actions.selectionText(), editing: false };
          },
          <Link size={21} />,
        )}
        {btn('Picture', undefined, actions.pickImage, <ImagePlus size={21} />)}
        {btn('Formula', st.block === 'math', actions.insertFormula, <Sigma size={21} />)}
        {btn('Insert', undefined, () => (sheet.value = { kind: 'insert' }), <Plus size={22} />)}
        {sep}
        {btn('Undo', undefined, x('undo'), <Undo2 size={21} />, !st.canUndo)}
        {btn('Redo', undefined, x('redo'), <Redo2 size={21} />, !st.canRedo)}
      </div>
    </div>
  );
}
