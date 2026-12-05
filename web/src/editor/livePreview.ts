import { syntaxTree } from '@codemirror/language';
import { type EditorState, type Range, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import type { SyntaxNodeRef } from '@lezer/common';

export interface PreviewOptions {
  /** Turns a link/image destination from the note into a URL the browser can load, or null. */
  resolveSrc: (url: string) => string | null;
}

// ---------------------------------------------------------------- widgets

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number,
  ) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.pos === this.pos;
  }
  toDOM(view: EditorView) {
    const box = document.createElement('span');
    box.className = `cm-task${this.checked ? ' cm-task-checked' : ''}`;
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(this.checked));
    box.setAttribute('aria-label', this.checked ? 'Mark as not done' : 'Mark as done');
    box.tabIndex = -1;
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (view.state.readOnly) return;
      const at = this.pos + 1;
      const cur = view.state.sliceDoc(at, at + 1);
      view.dispatch({ changes: { from: at, to: at + 1, insert: cur === ' ' ? 'x' : ' ' }, userEvent: 'input.toggle' });
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }
  eq(other: BulletWidget) {
    return other.depth === this.depth;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-bullet';
    s.textContent = ['•', '◦', '▪'][this.depth % 3];
    return s;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span');
    wrap.className = 'cm-image';
    const img = document.createElement('img');
    img.src = this.src;
    img.alt = this.alt;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    img.addEventListener('load', () => view.requestMeasure());
    img.addEventListener('error', () => {
      wrap.classList.add('cm-image-broken');
      wrap.textContent = this.alt ? `Image not found: ${this.alt}` : 'Image not found';
      view.requestMeasure();
    });
    wrap.appendChild(img);
    return wrap;
  }
  get estimatedHeight() {
    return 200;
  }
}

/** Typeset math. Clicking it puts the cursor in its source. */
class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
  ) {
    super();
  }
  eq(other: MathWidget) {
    return other.tex === this.tex && other.display === this.display;
  }
  toDOM(view: EditorView) {
    const el = document.createElement(this.display ? 'div' : 'span');
    el.className = `cm-math ${this.display ? 'cm-math-display' : 'cm-math-inline'}`;
    el.textContent = this.tex;
    el.setAttribute('aria-label', `Math: ${this.tex}`);
    void import('../lib/katex').then(({ typesetInto }) => {
      typesetInto(el, this.tex, this.display);
      view.requestMeasure();
    });
    el.addEventListener('mousedown', (e) => {
      if ((e as MouseEvent).button !== 0) return;
      e.preventDefault();
      const pos = view.posAtDOM(el);
      view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, pos + (this.display ? 2 : 1)) } });
      view.focus();
    });
    return el;
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return this.display ? 52 : -1;
  }
}

class RuleWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-rule';
    return s;
  }
}

// ---------------------------------------------------------------- helpers

const hide = Decoration.replace({});
const line = (cls: string) => Decoration.line({ class: cls });

function activeLines(view: EditorView): Set<number> {
  const out = new Set<number>();
  if (!view.hasFocus) return out;
  for (const r of view.state.selection.ranges) {
    const a = view.state.doc.lineAt(r.from).number;
    const b = view.state.doc.lineAt(r.to).number;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return out;
}

function nodeLines(state: EditorState, from: number, to: number): [number, number] {
  return [state.doc.lineAt(from).number, state.doc.lineAt(Math.max(from, to - 1)).number];
}

function touches(active: Set<number>, state: EditorState, from: number, to: number): boolean {
  const [a, b] = nodeLines(state, from, to);
  for (let i = a; i <= b; i++) if (active.has(i)) return true;
  return false;
}

function frontMatterEnd(state: EditorState): number {
  const doc = state.doc;
  if (doc.lines < 2 || doc.line(1).text.trim() !== '---') return -1;
  for (let i = 2; i <= Math.min(doc.lines, 200); i++) {
    const t = doc.line(i).text.trim();
    if (t === '---' || t === '...') return i;
  }
  return -1;
}

function listDepth(node: SyntaxNodeRef): number {
  let depth = 0;
  for (let p = node.node.parent; p; p = p.parent) if (p.name === 'BulletList' || p.name === 'OrderedList') depth++;
  return Math.max(0, depth - 1);
}

// ---------------------------------------------------------------- the plugin

function build(view: EditorView, opts: PreviewOptions): { decorations: DecorationSet; atomic: DecorationSet } {
  const { state } = view;
  const active = activeLines(view);
  const decos: Range<Decoration>[] = [];
  const fmEnd = frontMatterEnd(state);
  if (fmEnd > 0) {
    for (let i = 1; i <= fmEnd; i++) {
      const l = state.doc.line(i);
      decos.push(line(`cm-frontmatter${i === 1 ? ' cm-frontmatter-start' : ''}${i === fmEnd ? ' cm-frontmatter-end' : ''}`).range(l.from));
    }
  }
  const fmTo = fmEnd > 0 ? state.doc.line(fmEnd).to : -1;

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.from <= fmTo) return node.name === 'Document';
        const name = node.name;
        if (/^ATXHeading[1-6]$/.test(name) || /^SetextHeading[12]$/.test(name)) {
          const level = name.endsWith('2') && name.startsWith('Setext') ? 2 : Number(name.slice(-1));
          const [a, b] = nodeLines(state, node.from, node.to);
          for (let i = a; i <= b; i++) decos.push(line(`cm-heading cm-h${level}`).range(state.doc.line(i).from));
          return;
        }
        switch (name) {
          case 'HeaderMark': {
            if (touches(active, state, node.from, node.to)) return;
            const parent = node.node.parent?.name ?? '';
            if (parent.startsWith('Setext')) {
              decos.push(hide.range(node.from, node.to));
              return;
            }
            let end = node.to;
            if (state.sliceDoc(end, end + 1) === ' ') end++;
            let start = node.from;
            if (start > 0 && state.sliceDoc(start - 1, start) === ' ' && node.from > state.doc.lineAt(node.from).from) start--;
            decos.push(hide.range(start, end));
            return;
          }
          case 'InlineMath': {
            if (touches(active, state, node.from, node.to)) return false;
            const marks = node.node.getChildren('MathMark');
            if (marks.length < 2) return false;
            const display = marks[0].to - marks[0].from === 2;
            const tex = state.sliceDoc(marks[0].to, marks[1].from).trim();
            decos.push(Decoration.replace({ widget: new MathWidget(tex, display) }).range(node.from, node.to));
            return false;
          }
          case 'BlockMath': {
            const [a, b] = nodeLines(state, node.from, node.to);
            for (let i = a; i <= b; i++) decos.push(line(`cm-math-src${i === a ? ' cm-math-src-start' : ''}${i === b ? ' cm-math-src-end' : ''}`).range(state.doc.line(i).from));
            return false;
          }
          case 'Highlight':
            decos.push(Decoration.mark({ class: 'cm-highlight' }).range(node.from, node.to));
            return;
          case 'HighlightMark':
          case 'EmphasisMark':
          case 'StrikethroughMark':
            if (!touches(active, state, node.from, node.to)) decos.push(hide.range(node.from, node.to));
            return;
          case 'CodeMark': {
            const parent = node.node.parent?.name;
            if (parent === 'InlineCode' && !touches(active, state, node.from, node.to)) decos.push(hide.range(node.from, node.to));
            return;
          }
          case 'FencedCode': {
            const [a, b] = nodeLines(state, node.from, node.to);
            for (let i = a; i <= b; i++) {
              const cls = `cm-codeblock${i === a ? ' cm-codeblock-start' : ''}${i === b ? ' cm-codeblock-end' : ''}`;
              decos.push(line(cls).range(state.doc.line(i).from));
            }
            return;
          }
          case 'Blockquote': {
            const [a, b] = nodeLines(state, node.from, node.to);
            for (let i = a; i <= b; i++) decos.push(line('cm-quote').range(state.doc.line(i).from));
            return;
          }
          case 'QuoteMark': {
            if (touches(active, state, node.from, node.to)) return;
            let end = node.to;
            if (state.sliceDoc(end, end + 1) === ' ') end++;
            decos.push(hide.range(node.from, end));
            return;
          }
          case 'HorizontalRule': {
            const l = state.doc.lineAt(node.from);
            decos.push(line('cm-hr-line').range(l.from));
            if (!touches(active, state, node.from, node.to)) decos.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to));
            return;
          }
          case 'ListMark': {
            const item = node.node.parent;
            const list = item?.parent;
            const isTask = !!item?.getChild('Task');
            if (touches(active, state, node.from, node.to) && !isTask) return;
            if (isTask) {
              // Tasks show only their checkbox.
              let end = node.to;
              if (state.sliceDoc(end, end + 1) === ' ') end++;
              const task = item!.getChild('Task')!;
              const marker = task.getChild('TaskMarker');
              const sel = state.selection.main;
              if (marker && !(view.hasFocus && sel.from <= marker.to && sel.to >= node.from)) decos.push(hide.range(node.from, end));
              return;
            }
            if (list?.name === 'BulletList') decos.push(Decoration.replace({ widget: new BulletWidget(listDepth(node)) }).range(node.from, node.to));
            return;
          }
          case 'TaskMarker': {
            const sel = state.selection.main;
            const editingMarker = view.hasFocus && sel.from <= node.to && sel.to >= node.from;
            const checked = /x/i.test(state.sliceDoc(node.from + 1, node.from + 2));
            if (!editingMarker) decos.push(Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }).range(node.from, node.to));
            if (checked) {
              const l = state.doc.lineAt(node.from);
              decos.push(line('cm-task-done').range(l.from));
            }
            return;
          }
          case 'Image': {
            if (touches(active, state, node.from, node.to)) return;
            const urlNode = node.node.getChild('URL');
            if (!urlNode) return;
            const url = state.sliceDoc(urlNode.from, urlNode.to).replace(/^<|>$/g, '');
            const src = opts.resolveSrc(url);
            if (!src) return;
            const text = state.sliceDoc(node.from, node.to);
            const alt = /^!\[([^\]]*)\]/.exec(text)?.[1] ?? '';
            decos.push(Decoration.replace({ widget: new ImageWidget(src, alt) }).range(node.from, node.to));
            return false;
          }
          case 'Link': {
            const urlNode = node.node.getChild('URL');
            const marks = node.node.getChildren('LinkMark');
            if (!urlNode || marks.length < 2) return;
            const url = state.sliceDoc(urlNode.from, urlNode.to).replace(/^<|>$/g, '');
            const labelFrom = marks[0].to;
            const labelTo = marks[1].from;
            if (labelTo > labelFrom) {
              decos.push(Decoration.mark({ class: 'cm-link-label', attributes: { 'data-href': url } }).range(labelFrom, labelTo));
            }
            if (!touches(active, state, node.from, node.to) && labelTo > labelFrom) {
              decos.push(hide.range(node.from, labelFrom));
              decos.push(hide.range(labelTo, node.to));
            }
            return false;
          }
          case 'Autolink':
          case 'URL': {
            if (node.node.parent?.name === 'Link' || node.node.parent?.name === 'Image') return;
            const raw = state.sliceDoc(node.from, node.to).replace(/^<|>$/g, '');
            if (/^(https?:|mailto:)/i.test(raw)) decos.push(Decoration.mark({ class: 'cm-bare-url', attributes: { 'data-href': raw } }).range(node.from, node.to));
            return;
          }
          case 'Table': {
            const [a, b] = nodeLines(state, node.from, node.to);
            for (let i = a; i <= b; i++) decos.push(line('cm-table-line').range(state.doc.line(i).from));
            return false;
          }
          default:
            return;
        }
      },
    });
  }
  const set = Decoration.set(decos, true);
  // Hidden markup and widgets move and delete as one unit; styled text stays editable.
  const atomic = Decoration.set(
    decos.filter((d) => d.from < d.to && (d.value.spec.widget || (!d.value.spec.class && !d.value.spec.attributes))),
    true,
  );
  return { decorations: set, atomic };
}

export function livePreview(opts: PreviewOptions) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      atomic: DecorationSet;
      constructor(view: EditorView) {
        ({ decorations: this.decorations, atomic: this.atomic } = build(view, opts));
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
          ({ decorations: this.decorations, atomic: this.atomic } = build(u.view, opts));
        }
      }
    },
    {
      decorations: (v) => v.decorations,
      provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.atomic ?? Decoration.none),
    },
  );
}

// ---------------------------------------------------------------- [[wiki links]] and #tags

const WIKI = /\[\[([^[\]\n|#]+)(#[^[\]\n|]*)?(?:\|([^[\]\n]*))?\]\]/g;
const TAG = /(^|[\s(,;])(#[\p{L}][\p{L}\p{N}_\-/]*)/gu;

function inCode(state: EditorState, pos: number): boolean {
  let node = syntaxTree(state).resolveInner(pos, 1);
  for (let n: typeof node | null = node; n; n = n.parent) {
    if (n.name === 'InlineCode' || n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'CodeText' || n.name === 'URL') return true;
  }
  return false;
}

function buildRefs(view: EditorView): DecorationSet {
  const { state } = view;
  const active = activeLines(view);
  const decos: Range<Decoration>[] = [];
  const fmEnd = frontMatterEnd(state);
  const fmTo = fmEnd > 0 ? state.doc.line(fmEnd).to : -1;
  for (const { from, to } of view.visibleRanges) {
    const text = state.sliceDoc(from, to);
    WIKI.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = WIKI.exec(text))) {
      const start = from + m.index;
      const end = start + m[0].length;
      if (start <= fmTo || inCode(state, start)) continue;
      const target = m[1].trim();
      const isActive = touches(active, state, start, end);
      if (isActive) {
        decos.push(Decoration.mark({ class: 'cm-wikilink cm-wikilink-raw', attributes: { 'data-wiki': target } }).range(start, end));
      } else {
        const alias = m[3];
        const shownFrom = alias !== undefined ? end - 2 - alias.length : start + 2;
        const shownTo = end - 2;
        decos.push(hide.range(start, shownFrom));
        if (shownTo > shownFrom) decos.push(Decoration.mark({ class: 'cm-wikilink', attributes: { 'data-wiki': target } }).range(shownFrom, shownTo));
        decos.push(hide.range(shownTo, end));
      }
    }
    TAG.lastIndex = 0;
    while ((m = TAG.exec(text))) {
      const start = from + m.index + m[1].length;
      const end = start + m[2].length;
      if (start <= fmTo || inCode(state, start)) continue;
      const lineStart = state.doc.lineAt(start).from;
      if (start === lineStart && /^#{1,6}\s/.test(state.sliceDoc(start, start + 7))) continue;
      decos.push(Decoration.mark({ class: 'cm-hashtag', attributes: { 'data-tag': m[2].slice(1).replace(/[/-]+$/, '').toLowerCase() } }).range(start, end));
    }
  }
  return Decoration.set(decos, true);
}

export const refs = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildRefs(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged) this.decorations = buildRefs(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---------------------------------------------------------------- display math

const setFocus = StateEffect.define<boolean>();

interface MathBlocks {
  focused: boolean;
  decorations: DecorationSet;
}

function buildMathBlocks(state: EditorState, focused: boolean): DecorationSet {
  const decos: Range<Decoration>[] = [];
  const sel = state.selection;
  const fmEnd = frontMatterEnd(state);
  const fmTo = fmEnd > 0 ? state.doc.line(fmEnd).to : -1;
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.name !== 'BlockMath') return;
      if (node.from <= fmTo) return false;
      const marks = node.node.getChildren('MathMark');
      if (marks.length < 2) return false;
      const from = state.doc.lineAt(node.from).from;
      const to = state.doc.lineAt(node.to).to;
      if (focused && sel.ranges.some((r) => r.to >= from && r.from <= to)) return false;
      let tex = state.sliceDoc(marks[0].to, marks[marks.length - 1].from);
      let quoted = false;
      for (let p = node.node.parent; p; p = p.parent) if (p.name === 'Blockquote') quoted = true;
      if (quoted) tex = tex.replace(/^[ \t]*(?:>[ \t]?)+/gm, '');
      decos.push(Decoration.replace({ widget: new MathWidget(tex.trim(), true), block: true }).range(from, to));
      return false;
    },
  });
  return Decoration.set(decos, true);
}

/** `$$ … $$` blocks show typeset unless the cursor is in them. (Block widgets need a state field.) */
export const mathBlocks = StateField.define<MathBlocks>({
  create: (state) => ({ focused: false, decorations: buildMathBlocks(state, false) }),
  update(value, tr) {
    let focused = value.focused;
    for (const e of tr.effects) if (e.is(setFocus)) focused = e.value;
    if (focused !== value.focused || tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
      return { focused, decorations: buildMathBlocks(tr.state, focused) };
    }
    return value;
  },
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.decorations),
    EditorView.atomicRanges.of((view) => view.state.field(f).decorations),
    EditorView.focusChangeEffect.of((_state, focusing) => setFocus.of(focusing)),
  ],
});
