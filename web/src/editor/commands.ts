import { EditorSelection, type ChangeSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { indentLess, indentMore } from '@codemirror/commands';
import { yUndoManagerKeymap } from 'y-codemirror.next';

/** Wraps the selection in a marker (or unwraps it), e.g. ** for bold. */
export function toggleWrap(view: EditorView, marker: string): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const tr = state.changeByRange((range) => {
    const len = marker.length;
    const before = state.sliceDoc(range.from - len, range.from);
    const after = state.sliceDoc(range.to, range.to + len);
    if (before === marker && after === marker) {
      return {
        changes: [
          { from: range.from - len, to: range.from, insert: '' },
          { from: range.to, to: range.to + len, insert: '' },
        ],
        range: EditorSelection.range(range.from - len, range.to - len),
      };
    }
    const text = state.sliceDoc(range.from, range.to);
    if (text.startsWith(marker) && text.endsWith(marker) && text.length >= len * 2) {
      return {
        changes: { from: range.from, to: range.to, insert: text.slice(len, text.length - len) },
        range: EditorSelection.range(range.from, range.to - len * 2),
      };
    }
    if (range.empty) {
      // Wrap the word under the cursor, or open an empty pair.
      const word = state.wordAt(range.from);
      if (word) {
        return {
          changes: [
            { from: word.from, insert: marker },
            { from: word.to, insert: marker },
          ],
          range: EditorSelection.cursor(range.from + len),
        };
      }
      return { changes: { from: range.from, insert: marker + marker }, range: EditorSelection.cursor(range.from + len) };
    }
    return {
      changes: [
        { from: range.from, insert: marker },
        { from: range.to, insert: marker },
      ],
      range: EditorSelection.range(range.from + len, range.to + len),
    };
  });
  view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input.format' }));
  view.focus();
  return true;
}

const PREFIX_RE = /^(\s*)(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)?/;

/** Sets or clears a line prefix (list, task, quote) on every selected line. */
export function toggleLinePrefix(view: EditorView, kind: 'bullet' | 'number' | 'task' | 'quote'): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) lines.add(n);
  }
  const want = (i: number) => (kind === 'bullet' ? '- ' : kind === 'task' ? '- [ ] ' : kind === 'quote' ? '> ' : `${i}. `);
  const isKind = (p: string) =>
    kind === 'bullet' ? /^[-*+]\s+(?!\[[ xX]\])/.test(p) : kind === 'task' ? /^[-*+]\s+\[[ xX]\]/.test(p) : kind === 'quote' ? /^>/.test(p) : /^\d+[.)]/.test(p);
  const all = [...lines].every((n) => {
    const m = PREFIX_RE.exec(state.doc.line(n).text)!;
    return !!m[2] && isKind(m[2]);
  });
  const changes: ChangeSpec[] = [];
  let i = 1;
  for (const n of [...lines].sort((a, b) => a - b)) {
    const l = state.doc.line(n);
    const m = PREFIX_RE.exec(l.text)!;
    const from = l.from + m[1].length;
    const to = from + (m[2]?.length ?? 0);
    const keepHeading = m[2] && /^#/.test(m[2]);
    if (all) changes.push({ from, to, insert: '' });
    else changes.push({ from, to: keepHeading ? from : to, insert: want(i++) });
  }
  view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
  view.focus();
  return true;
}

/** Cycles the current line: paragraph → H1 → H2 → H3 → paragraph. */
export function cycleHeading(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const l = state.doc.lineAt(state.selection.main.head);
  const m = /^(#{1,6})\s+/.exec(l.text);
  const level = m ? m[1].length : 0;
  const next = level >= 3 ? 0 : level + 1;
  const insert = next ? `${'#'.repeat(next)} ` : '';
  view.dispatch({ changes: { from: l.from, to: l.from + (m ? m[0].length : 0), insert }, userEvent: 'input.format' });
  view.focus();
  return true;
}

export function setHeading(view: EditorView, level: number): boolean {
  if (view.state.readOnly) return false;
  const l = view.state.doc.lineAt(view.state.selection.main.head);
  const m = /^(#{1,6})\s+/.exec(l.text);
  const insert = level ? `${'#'.repeat(level)} ` : '';
  view.dispatch({ changes: { from: l.from, to: l.from + (m ? m[0].length : 0), insert }, userEvent: 'input.format' });
  return true;
}

/** Toggles the checkbox of the task on the cursor's line, making it a task if needed. */
export function toggleTask(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const l = state.doc.lineAt(state.selection.main.head);
  const m = /^(\s*[-*+]\s+)\[([ xX])\]/.exec(l.text);
  if (m) {
    const at = l.from + m[1].length + 1;
    view.dispatch({ changes: { from: at, to: at + 1, insert: m[2] === ' ' ? 'x' : ' ' }, userEvent: 'input.toggle' });
    return true;
  }
  return toggleLinePrefix(view, 'task');
}

export function insertLink(view: EditorView, url = ''): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const r = state.selection.main;
  const text = state.sliceDoc(r.from, r.to);
  const looksLikeUrl = /^https?:\/\/\S+$/.test(text);
  const label = looksLikeUrl ? '' : text;
  const dest = looksLikeUrl ? text : url;
  const insert = `[${label}](${dest})`;
  // Put the cursor where typing makes sense: the label if empty, else the address.
  const cursor = label ? r.from + label.length + 3 : r.from + 1;
  view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: EditorSelection.cursor(dest && !label ? r.from + 1 : cursor), userEvent: 'input.format' });
  view.focus();
  return true;
}

export function insertText(view: EditorView, text: string): void {
  const r = view.state.selection.main;
  view.dispatch({ changes: { from: r.from, to: r.to, insert: text }, selection: EditorSelection.cursor(r.from + text.length), scrollIntoView: true });
}

/** Indent/outdent list items with Tab, like every other notes app. */
export function listIndent(view: EditorView, out: boolean): boolean {
  if (view.state.readOnly) return false;
  const l = view.state.doc.lineAt(view.state.selection.main.head);
  if (!/^\s*([-*+]|\d+[.)])\s/.test(l.text)) return false;
  return out ? indentLess(view) : indentMore(view);
}

/** Undo/redo through the shared-document undo manager (only your own edits). */
export function undo(view: EditorView): boolean {
  return yUndoManagerKeymap.find((k) => k.key === 'Mod-z')?.run?.(view) ?? false;
}

export function redo(view: EditorView): boolean {
  return yUndoManagerKeymap.find((k) => k.key === 'Mod-Shift-z')?.run?.(view) ?? false;
}

/** Math: wraps a selection in $ … $, or starts a $$ block on a line of its own. */
export function insertMath(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty && !state.sliceDoc(sel.from, sel.to).includes('\n')) return toggleWrap(view, '$');
  const line = state.doc.lineAt(sel.head);
  const blank = line.text.trim() === '';
  const at = blank ? line.from : line.to;
  const insert = blank ? '$$\n\n$$' : '\n$$\n\n$$';
  view.dispatch({
    changes: { from: at, to: blank ? line.to : at, insert },
    selection: { anchor: at + (blank ? 3 : 4) },
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  view.focus();
  return true;
}
