import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, highlightSpecialChars, keymap, placeholder, rectangularSelection } from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autocompletion, completionKeymap, type CompletionContext } from '@codemirror/autocomplete';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { livePreview, mathBlocks, refs } from './livePreview';
import { dogearMarkdown } from './mdext';
import { editorTheme, highlight } from './theme';
import { insertLink, insertMath, insertText, listIndent, toggleTask, toggleWrap, cycleHeading } from './commands';

/** The shared text lives under this name in a note's Yjs document (as in lib/docs). */
const TEXT = 'content';

export interface EditorOptions {
  /** The note's shared document and who else is in it (a LiveDoc in the web app). */
  doc: { doc: Y.Doc; awareness: Awareness };
  readOnly: boolean;
  nonce: string | null;
  resolveSrc: (url: string) => string | null;
  open: (kind: 'url' | 'wiki' | 'tag', value: string, newTab: boolean) => void;
  titles: () => Array<{ id: string; title: string }>;
  upload: (files: File[]) => Promise<string[]>;
  onFocusChange?: (focused: boolean) => void;
  /** Extra space kept around the cursor when scrolling to it (a phone's formatting bar). */
  scrollMargin?: { top: number; bottom: number };
  placeholder?: string;
  /** After every change of text, selection or focus (the apps' formatting bar). */
  onUpdate?: (view: EditorView) => void;
}

export interface EditorHandle {
  view: EditorView;
  /** Undo history (shared with the Yjs binding). */
  undoManager: Y.UndoManager;
  setReadOnly: (ro: boolean) => void;
  destroy: () => void;
}

function wikiCompletion(titles: EditorOptions['titles']) {
  return (ctx: CompletionContext) => {
    const m = ctx.matchBefore(/\[\[[^\]\n|#]*$/);
    if (!m) return null;
    const q = m.text.slice(2).toLowerCase();
    const options = titles()
      .filter((t) => t.title.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.title.toLowerCase().startsWith(q)) - Number(!b.title.toLowerCase().startsWith(q)) || a.title.localeCompare(b.title))
      .slice(0, 40)
      .map((t) => ({
        label: t.title,
        apply: (view: EditorView, _c: unknown, from: number, to: number) => {
          const closing = view.state.sliceDoc(to, to + 2) === ']]';
          const insert = closing ? t.title : `${t.title}]]`;
          view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length + (closing ? 2 : 0) } });
        },
      }));
    return { from: m.from + 2, options, filter: false };
  };
}

export function createEditor(parent: HTMLElement, opts: EditorOptions): EditorHandle {
  const ytext = opts.doc.doc.getText(TEXT);
  const undoManager = new Y.UndoManager(ytext);
  const readOnly = new Compartment();
  const roExt = (ro: boolean) => [EditorState.readOnly.of(ro), EditorView.editable.of(!ro)];

  const formatting = Prec.high(
    keymap.of([
      { key: 'Mod-b', run: (v) => toggleWrap(v, '**') },
      { key: 'Mod-i', run: (v) => toggleWrap(v, '*') },
      { key: 'Mod-e', run: (v) => toggleWrap(v, '`') },
      { key: 'Mod-Shift-x', run: (v) => toggleWrap(v, '~~') },
      { key: 'Mod-Shift-h', run: (v) => toggleWrap(v, '==') },
      { key: 'Mod-Shift-m', run: (v) => insertMath(v) },
      { key: 'Mod-k', run: (v) => insertLink(v) },
      { key: 'Mod-Enter', run: (v) => toggleTask(v) },
      { key: 'Mod-Alt-h', run: (v) => cycleHeading(v) },
      { key: 'Tab', run: (v) => listIndent(v, false) },
      { key: 'Shift-Tab', run: (v) => listIndent(v, true) },
    ]),
  );

  const handlers = EditorView.domEventHandlers({
    mousedown: (e, view) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-href],[data-wiki],[data-tag]');
      if (!el || e.button !== 0 || e.shiftKey) return false;
      // Rendered links open on click; while the line shows its markup, use Ctrl/⌘-click.
      const rendered = !el.classList.contains('cm-wikilink-raw') && (!view.hasFocus || !lineIsActive(view, el));
      if (!rendered && !(e.metaKey || e.ctrlKey)) return false;
      e.preventDefault();
      const newTab = e.metaKey || e.ctrlKey;
      if (el.dataset.href) opts.open('url', el.dataset.href, newTab);
      else if (el.dataset.wiki) opts.open('wiki', el.dataset.wiki, newTab);
      else if (el.dataset.tag) opts.open('tag', el.dataset.tag, newTab);
      return true;
    },
    paste: (e, view) => {
      if (view.state.readOnly) return false;
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length) {
        e.preventDefault();
        void opts.upload(files).then((snippets) => snippets.length && insertText(view, snippets.join('\n')));
        return true;
      }
      // Pasting an address over selected text makes a link.
      const text = e.clipboardData?.getData('text/plain') ?? '';
      const sel = view.state.selection.main;
      if (!sel.empty && /^https?:\/\/\S+$/.test(text.trim())) {
        e.preventDefault();
        const label = view.state.sliceDoc(sel.from, sel.to);
        view.dispatch({ changes: { from: sel.from, to: sel.to, insert: `[${label}](${text.trim()})` } });
        return true;
      }
      return false;
    },
    drop: (e, view) => {
      if (view.state.readOnly) return false;
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return false;
      e.preventDefault();
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
      view.dispatch({ selection: { anchor: pos } });
      void opts.upload(files).then((snippets) => snippets.length && insertText(view, snippets.join('\n')));
      return true;
    },
    focus: () => {
      opts.onFocusChange?.(true);
      return false;
    },
    blur: () => {
      opts.onFocusChange?.(false);
      return false;
    },
  });

  const state = EditorState.create({
    doc: ytext.toString(),
    extensions: [
      highlightSpecialChars(),
      drawSelection(),
      dropCursor(),
      rectangularSelection(),
      indentOnInput(),
      highlightSelectionMatches(),
      EditorView.lineWrapping,
      EditorState.allowMultipleSelections.of(true),
      ...(opts.nonce ? [EditorView.cspNonce.of(opts.nonce)] : []),
      formatting,
      markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: true, extensions: [dogearMarkdown] }),
      syntaxHighlighting(highlight),
      livePreview({ resolveSrc: opts.resolveSrc }),
      mathBlocks,
      refs,
      yCollab(ytext, opts.doc.awareness, { undoManager }),
      keymap.of([...yUndoManagerKeymap, ...completionKeymap, ...searchKeymap, ...defaultKeymap, indentWithTab]),
      autocompletion({ override: [wikiCompletion(opts.titles)], icons: false, activateOnTyping: true }),
      placeholder(opts.placeholder ?? 'Start writing'),
      ...(opts.onUpdate ? [EditorView.updateListener.of((u) => (u.docChanged || u.selectionSet || u.focusChanged) && opts.onUpdate?.(u.view))] : []),
      ...(opts.scrollMargin ? [EditorView.scrollMargins.of(() => ({ top: opts.scrollMargin!.top, bottom: opts.scrollMargin!.bottom }))] : []),
      EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences', 'aria-label': 'Note text' }),
      readOnly.of(roExt(opts.readOnly)),
      handlers,
      editorTheme,
    ],
  });

  const view = new EditorView({ state, parent });
  return {
    view,
    undoManager,
    setReadOnly: (ro) => view.dispatch({ effects: readOnly.reconfigure(roExt(ro)) }),
    destroy: () => {
      view.destroy();
      undoManager.destroy();
    },
  };
}

function lineIsActive(view: EditorView, el: HTMLElement): boolean {
  try {
    const pos = view.posAtDOM(el);
    const lineNo = view.state.doc.lineAt(pos).number;
    return view.state.selection.ranges.some((r) => view.state.doc.lineAt(r.from).number <= lineNo && view.state.doc.lineAt(r.to).number >= lineNo);
  } catch {
    return false;
  }
}
