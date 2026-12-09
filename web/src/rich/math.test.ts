// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { createRichEditor, type RichEditor } from './editor';
import { cleanTex } from './mathtex';
import { currentMathEdit, onMathEditing } from './mathedit';
import { noteIntent } from './views';

// MathLive needs a real browser. Without it the formula editor still works, as LaTeX: that's
// what these tests drive (the visual editor is tested in a browser).
vi.mock('./mathlive', () => {
  throw new Error('no MathLive here');
});

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
});

const editors: RichEditor[] = [];
afterEach(() => {
  currentMathEdit()?.close();
  while (editors.length) editors.pop()!.destroy();
  document.body.innerHTML = '';
});

function make(text: string) {
  const ydoc = new Y.Doc();
  const ytext = ydoc.getText('content');
  ydoc.transact(() => ytext.insert(0, text));
  const mount = document.createElement('div');
  mount.className = 'rich-host';
  document.body.appendChild(mount);
  const editor = createRichEditor({
    mount,
    ytext,
    resolveSrc: (s) => s,
    onWiki: () => {},
    onLink: () => {},
    typeset: (el, tex) => {
      el.textContent = tex;
    },
  });
  editors.push(editor);
  return { editor, ytext, view: editor.view };
}

/** Lets the formula editor finish opening (MathLive's import fails, then it opens as LaTeX). */
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

function formulaPos(view: RichEditor['view'], n = 0): number {
  const found: number[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'math_inline' || node.type.name === 'math_block') found.push(pos);
  });
  return found[n];
}

function open(view: RichEditor['view'], n = 0) {
  noteIntent(view, { kind: 'point', x: 0, y: 0 });
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, formulaPos(view, n))));
}

const source = () => document.querySelector<HTMLTextAreaElement>('.math-source')!;

function typeSource(text: string) {
  const s = source();
  s.value = text;
  s.dispatchEvent(new Event('input', { bubbles: true }));
}

function key(el: Element, k: string, init: KeyboardEventInit = {}) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
}

describe('LaTeX from the visual editor', () => {
  it('leaves empty slots empty', () => {
    expect(cleanTex('\\frac{\\placeholder{}}{\\placeholder{}}')).toBe('\\frac{}{}');
    expect(cleanTex('\\sqrt[\\placeholder{}]{x}')).toBe('\\sqrt[]{x}');
    expect(cleanTex('\\lim_{\\placeholder[a]{}\\to\\placeholder{}}')).toBe('\\lim_{\\to}');
    expect(cleanTex(' x^2+\\placeholder{y} ')).toBe('x^2+{y}');
    expect(cleanTex('\\frac{47}{C_f\\sqrt{Mp}}')).toBe('\\frac{47}{C_f\\sqrt{Mp}}');
  });
});

describe('editing a formula', () => {
  it('opens a formula that is tapped, and writes what is typed into the note as it goes', async () => {
    const { ytext, view } = make('Power $P=IV$ here\n');
    const seen: boolean[] = [];
    const stop = onMathEditing((e) => seen.push(e));
    open(view);
    await settle();
    expect(currentMathEdit()?.editing).toBe(true);
    expect(document.querySelector('.math-node.math-editing')).not.toBeNull();
    expect(source().value).toBe('P=IV');
    typeSource('P=I^2R');
    expect(ytext.toString()).toBe('Power $P=I^2R$ here\n');
    // Enter: done, with the caret just after the formula.
    key(source(), 'Enter');
    expect(currentMathEdit()).toBeNull();
    expect(document.querySelector('.math-bar')).toBeNull();
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    expect(view.state.selection.from).toBe(formulaPos(view) + 1);
    expect(seen).toEqual([true, false]);
    stop();
  });

  it('opens a new formula from the toolbar, and drops it if nothing was written', async () => {
    const { editor, ytext, view } = make('One\n');
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
    editor.exec('mathInline');
    await settle();
    expect(currentMathEdit()?.editing).toBe(true);
    key(source(), 'Escape');
    expect(currentMathEdit()).toBeNull();
    expect(ytext.toString()).toBe('One\n');
    let formulas = 0;
    view.state.doc.descendants((n) => {
      if (n.type.name === 'math_inline') formulas++;
    });
    expect(formulas).toBe(0);
  });

  it('removes a formula with its delete button', async () => {
    const { ytext, view } = make('A $x$ b\n');
    open(view);
    await settle();
    document.querySelector<HTMLButtonElement>('.math-delete')!.click();
    expect(currentMathEdit()).toBeNull();
    expect(ytext.toString()).toBe('A  b\n');
  });

  it('keeps a formula on its own line, and puts the caret on the line after it', async () => {
    const { ytext, view } = make('Before\n\n$$ E = mc^2 $$\n');
    open(view);
    await settle();
    typeSource('E = mc^3');
    key(source(), 'Enter', { ctrlKey: true });
    expect(ytext.toString()).toBe('Before\n\n$$ E = mc^3 $$\n');
    const after = view.state.selection.$from;
    expect(after.parent.type.name).toBe('paragraph');
    expect(after.pos).toBeGreaterThan(formulaPos(view));
  });

  it('only highlights a formula selected by undo or on the way to deleting it', async () => {
    const { editor, view } = make('Text\n\n$$ x $$\n\nAfter\n');
    // Backspace at the start of the line after a formula selects it.
    noteIntent(view, { kind: 'quiet' });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, formulaPos(view))));
    await settle();
    expect(currentMathEdit()).toBeNull();
    expect(document.querySelector('.math-node.selected')).not.toBeNull();
    // Undo back to it, likewise.
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    view.dispatch(view.state.tr.insertText('!'));
    editor.exec('undo');
    await settle();
    expect(currentMathEdit()).toBeNull();
  });

  it('closes when the caret moves elsewhere in the note, keeping what was written', async () => {
    const { ytext, view } = make('A $x$ b\n');
    open(view);
    await settle();
    typeSource('x+1');
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    expect(currentMathEdit()).toBeNull();
    expect(ytext.toString()).toBe('A $x+1$ b\n');
  });

  it('follows a change someone else makes to the formula being edited', async () => {
    const { ytext, view } = make('A $x$ b\n');
    open(view);
    await settle();
    ytext.doc!.transact(() => {
      const at = ytext.toString().indexOf('x');
      ytext.insert(at + 1, '^2');
    });
    await settle();
    await new Promise((r) => setTimeout(r, 200));
    expect(ytext.toString()).toBe('A $x^2$ b\n');
    const n = view.state.doc.nodeAt(formulaPos(view));
    expect(n?.attrs.tex).toBe('x^2');
  });
});
