import type { Node as PMNode } from 'prosemirror-model';
import { NodeSelection, Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView, type NodeView } from 'prosemirror-view';
import { schema, wikiLabel, wikiTarget } from './schema';

export interface ViewHooks {
  resolveSrc: (src: string) => string | null;
  onWiki: (target: string) => void;
  onLink: (href: string) => void;
  onEditLink?: (href: string, text: string) => void;
  onTag?: (tag: string) => void;
  typeset: (el: HTMLElement, tex: string, display: boolean) => void;
}

const N = schema.nodes;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ---------------------------------------------------------------- math

/** One-tap inserts for the math editor, so formulas don't need a full keyboard. */
const MATH_KEYS: Array<[label: string, insert: string, caret?: number]> = [
  ['a/b', '\\frac{}{}', 6],
  ['√', '\\sqrt{}', 6],
  ['x²', '^{2}'],
  ['xⁿ', '^{}', 2],
  ['xₙ', '_{}', 2],
  ['×', '\\times '],
  ['·', '\\cdot '],
  ['±', '\\pm '],
  ['≈', '\\approx '],
  ['≤', '\\le '],
  ['≥', '\\ge '],
  ['≠', '\\ne '],
  ['π', '\\pi '],
  ['θ', '\\theta '],
  ['Δ', '\\Delta '],
  ['μ', '\\mu '],
  ['Ω', '\\Omega '],
  ['∑', '\\sum_{}^{}', 6],
  ['∫', '\\int_{}^{}', 6],
  ['∞', '\\infty '],
  ['( )', '\\left(  \\right)', 7],
];

class MathView implements NodeView {
  dom: HTMLElement;
  private preview: HTMLElement;
  private panel: HTMLElement | null = null;
  private input: HTMLTextAreaElement | null = null;
  private tex = '';

  constructor(
    private node: PMNode,
    private view: EditorView,
    private getPos: () => number | undefined,
    private hooks: ViewHooks,
    private block: boolean,
  ) {
    this.dom = el(block ? 'div' : 'span', block ? 'math-node math-node-block' : 'math-node math-node-inline');
    this.preview = el(block ? 'div' : 'span', 'math-preview');
    this.dom.appendChild(this.preview);
    this.render(node.attrs.tex);
    this.dom.addEventListener('mousedown', (e) => {
      if (this.panel?.contains(e.target as Node)) return;
      e.preventDefault();
      const pos = this.getPos();
      if (pos === undefined || !this.view.editable) return;
      this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)));
      this.view.focus();
    });
  }

  private render(tex: string) {
    this.tex = tex;
    if (!tex.trim()) {
      this.preview.textContent = this.block ? 'Tap to write math' : 'math';
      this.preview.classList.add('math-empty');
      return;
    }
    this.preview.classList.remove('math-empty');
    this.hooks.typeset(this.preview, tex, this.block || !!this.node.attrs.display);
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    if (node.attrs.tex !== this.tex) this.render(node.attrs.tex);
    if (this.input && this.input.value !== node.attrs.tex) this.input.value = node.attrs.tex;
    return true;
  }

  selectNode() {
    this.dom.classList.add('selected');
    if (this.view.editable) this.open();
  }

  deselectNode() {
    this.dom.classList.remove('selected');
    this.close();
  }

  private commit(tex: string) {
    const pos = this.getPos();
    if (pos === undefined) return;
    const tr = this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, tex });
    tr.setSelection(NodeSelection.create(tr.doc, pos));
    this.view.dispatch(tr);
  }

  private done() {
    const pos = this.getPos();
    if (pos === undefined) return;
    const { state } = this.view;
    if (!this.tex.trim()) {
      // An empty formula goes away.
      this.view.dispatch(state.tr.delete(pos, pos + this.node.nodeSize));
      this.view.focus();
      return;
    }
    const after = pos + this.node.nodeSize;
    let tr = state.tr;
    if (this.block && (after >= state.doc.content.size || !state.doc.resolve(after).nodeAfter?.isTextblock)) tr = tr.insert(after, N.paragraph.create());
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, after + (this.block ? 1 : 0)))));
    this.view.dispatch(tr.scrollIntoView());
    this.view.focus();
  }

  private open() {
    if (this.panel) return;
    const panel = el('span', 'math-panel');
    panel.contentEditable = 'false';
    const input = el('textarea', 'math-input');
    input.value = this.node.attrs.tex;
    input.rows = this.block ? 3 : 1;
    input.placeholder = 'LaTeX, for example \\frac{47}{C_f \\sqrt{Mp}}';
    input.spellcheck = false;
    input.autocapitalize = 'off';
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('aria-label', 'Formula in LaTeX');
    input.addEventListener('input', () => this.commit(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (!this.block || e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        this.done();
      }
    });
    const keys = el('span', 'math-keys');
    for (const [label, insert, caret] of MATH_KEYS) {
      const b = el('button', 'math-key', label);
      b.type = 'button';
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const s = input.selectionStart ?? input.value.length;
        const t = input.selectionEnd ?? s;
        input.value = input.value.slice(0, s) + insert + input.value.slice(t);
        const at = s + (caret ?? insert.length);
        input.setSelectionRange(at, at);
        input.focus();
        this.commit(input.value);
      });
      keys.appendChild(b);
    }
    const ok = el('button', 'math-done', 'Done');
    ok.type = 'button';
    ok.addEventListener('mousedown', (e) => e.preventDefault());
    ok.addEventListener('click', () => this.done());
    const row = el('span', 'math-panel-row');
    row.append(input, ok);
    panel.append(row, keys);
    this.dom.appendChild(panel);
    this.panel = panel;
    this.input = input;
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      panel.scrollIntoView?.({ block: 'nearest' });
    });
  }

  private close() {
    this.panel?.remove();
    this.panel = null;
    this.input = null;
  }

  stopEvent(e: Event) {
    return !!this.panel && this.panel.contains(e.target as Node);
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    this.close();
  }
}

// ---------------------------------------------------------------- lists

class ListItemView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private box: HTMLElement | null = null;

  constructor(
    private node: PMNode,
    private view: EditorView,
    private getPos: () => number | undefined,
  ) {
    this.dom = el('li');
    if (node.attrs.checked === null) {
      this.contentDOM = this.dom;
      return;
    }
    this.dom.className = 'task';
    const box = el('span', 'task-box');
    box.contentEditable = 'false';
    box.setAttribute('role', 'checkbox');
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.view.editable) return;
      const pos = this.getPos();
      if (pos === undefined) return;
      this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, checked: !this.node.attrs.checked }));
    });
    this.box = box;
    this.contentDOM = el('div', 'task-text');
    this.dom.append(box, this.contentDOM);
    this.paint();
  }

  private paint() {
    const done = !!this.node.attrs.checked;
    this.dom.classList.toggle('task-done', done);
    this.box?.setAttribute('aria-checked', String(done));
    this.box?.setAttribute('aria-label', done ? 'Done. Tap to mark as not done' : 'Not done. Tap to mark as done');
  }

  update(node: PMNode) {
    if (node.type !== this.node.type || (node.attrs.checked === null) !== (this.node.attrs.checked === null)) return false;
    this.node = node;
    this.paint();
    return true;
  }

  stopEvent(e: Event) {
    return !!this.box && this.box.contains(e.target as Node);
  }

  ignoreMutation(m: MutationRecord | { type: 'selection'; target: Node }) {
    return !!this.box && this.box.contains(m.target);
  }
}

// ---------------------------------------------------------------- the rest

class ImageView implements NodeView {
  dom: HTMLElement;
  constructor(node: PMNode, hooks: ViewHooks) {
    this.dom = el('span', 'image-node');
    const img = el('img');
    const src = hooks.resolveSrc(String(node.attrs.src ?? ''));
    if (src) img.src = src;
    img.alt = node.attrs.alt ?? '';
    img.draggable = false;
    img.decoding = 'async';
    img.addEventListener('error', () => {
      this.dom.classList.add('image-broken');
      this.dom.textContent = node.attrs.alt ? `Picture not found: ${node.attrs.alt}` : 'Picture not found';
    });
    this.dom.appendChild(img);
  }
  selectNode() {
    this.dom.classList.add('selected');
  }
  deselectNode() {
    this.dom.classList.remove('selected');
  }
  ignoreMutation() {
    return true;
  }
}

class CodeView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private label: HTMLElement;
  constructor(node: PMNode) {
    this.dom = el('pre', 'code-node');
    this.label = el('span', 'code-lang');
    this.label.contentEditable = 'false';
    this.contentDOM = el('code');
    this.dom.append(this.label, this.contentDOM);
    this.label.textContent = String(node.attrs.params || '').split(/\s/)[0];
  }
  update(node: PMNode) {
    if (node.type !== N.code_block) return false;
    this.label.textContent = String(node.attrs.params || '').split(/\s/)[0];
    return true;
  }
  ignoreMutation(m: MutationRecord | { type: 'selection'; target: Node }) {
    return this.label.contains(m.target);
  }
}

function frontMatterView(node: PMNode): NodeView {
  const raw = String(node.attrs.raw ?? '');
  const dom = el('div', 'front-matter');
  dom.contentEditable = 'false';
  const tags: string[] = [];
  const inline = /^tags\s*:\s*\[(.*)\]\s*$/im.exec(raw);
  if (inline) tags.push(...inline[1].split(',').map((t) => t.trim().replace(/^["']|["']$/g, '')).filter(Boolean));
  else {
    const block = /^tags\s*:\s*\n((?:\s*-\s*.+\n?)+)/im.exec(raw);
    if (block) tags.push(...block[1].split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim().replace(/^["']|["']$/g, '')).filter(Boolean));
  }
  const summary = el('button', 'front-matter-summary');
  summary.type = 'button';
  summary.textContent = tags.length ? '' : 'Note details';
  for (const t of tags) summary.appendChild(el('span', 'tag-chip', `#${t.replace(/\s+/g, '-').toLowerCase()}`));
  const pre = el('pre', 'front-matter-raw', raw);
  pre.hidden = true;
  summary.addEventListener('click', () => {
    pre.hidden = !pre.hidden;
  });
  dom.append(summary, pre);
  return { dom, ignoreMutation: () => true, stopEvent: () => true };
}

function rawView(node: PMNode, inline: boolean): NodeView {
  const dom = el(inline ? 'span' : 'div', inline ? 'raw-inline' : 'raw-block', String(node.attrs.raw ?? ''));
  return { dom, ignoreMutation: () => true };
}

function wikiView(node: PMNode, hooks: ViewHooks): NodeView {
  const dom = el('a', 'wiki', wikiLabel(String(node.attrs.raw ?? '')));
  dom.setAttribute('role', 'link');
  dom.addEventListener('click', (e) => {
    e.preventDefault();
    hooks.onWiki(wikiTarget(String(node.attrs.raw ?? '')));
  });
  return { dom, ignoreMutation: () => true };
}

export function nodeViews(hooks: ViewHooks) {
  return {
    math_block: (n: PMNode, v: EditorView, g: () => number | undefined) => new MathView(n, v, g, hooks, true),
    math_inline: (n: PMNode, v: EditorView, g: () => number | undefined) => new MathView(n, v, g, hooks, false),
    list_item: (n: PMNode, v: EditorView, g: () => number | undefined) => new ListItemView(n, v, g),
    image: (n: PMNode) => new ImageView(n, hooks),
    code_block: (n: PMNode) => new CodeView(n),
    front_matter: (n: PMNode) => frontMatterView(n),
    html_block: (n: PMNode) => rawView(n, false),
    html_inline: (n: PMNode) => rawView(n, true),
    wiki_link: (n: PMNode) => wikiView(n, hooks),
  };
}

// ---------------------------------------------------------------- links and tags

export const linkBubbleKey = new PluginKey('link-bubble');

/** A small bar over a link the cursor is in: open it, change it, or remove it. */
export function linkBubble(hooks: ViewHooks): Plugin {
  return new Plugin({
    key: linkBubbleKey,
    view(view) {
      const bubble = el('div', 'link-bubble');
      bubble.hidden = true;
      const url = el('span', 'link-bubble-url');
      const open = el('button', 'link-bubble-btn', 'Open');
      const edit = el('button', 'link-bubble-btn', 'Edit');
      const remove = el('button', 'link-bubble-btn', 'Remove');
      for (const b of [open, edit, remove]) {
        b.type = 'button';
        b.addEventListener('mousedown', (e) => e.preventDefault());
      }
      bubble.append(url, open, edit, remove);
      view.dom.parentElement?.appendChild(bubble);
      let current: { href: string; from: number; to: number } | null = null;
      open.addEventListener('click', () => current && hooks.onLink(current.href));
      edit.addEventListener('click', () => {
        if (!current) return;
        const text = view.state.doc.textBetween(current.from, current.to);
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, current.from, current.to)));
        hooks.onEditLink?.(current.href, text);
      });
      remove.addEventListener('click', () => {
        if (!current) return;
        view.dispatch(view.state.tr.removeMark(current.from, current.to, schema.marks.link));
      });
      const place = () => {
        const { state } = view;
        const { $from, empty } = state.selection;
        const mark = empty ? schema.marks.link.isInSet($from.marks()) : null;
        if (!mark || !view.hasFocus()) {
          bubble.hidden = true;
          current = null;
          return;
        }
        // The whole link around the cursor.
        let from = $from.pos;
        let to = $from.pos;
        const parent = $from.parent;
        const start = $from.start();
        parent.forEach((child, off) => {
          const a = start + off;
          const b = a + child.nodeSize;
          if (mark.isInSet(child.marks) && b >= $from.pos && a <= $from.pos) {
            from = Math.min(from, a);
            to = Math.max(to, b);
          }
        });
        current = { href: String(mark.attrs.href), from, to };
        url.textContent = current.href;
        bubble.hidden = false;
        const coords = view.coordsAtPos(from);
        const host = bubble.offsetParent?.getBoundingClientRect() ?? { left: 0, top: 0 };
        bubble.style.left = `${Math.max(8, coords.left - host.left)}px`;
        bubble.style.top = `${coords.top - host.top - bubble.offsetHeight - 8}px`;
        edit.hidden = !view.editable;
        remove.hidden = !view.editable;
      };
      return {
        update: place,
        destroy: () => bubble.remove(),
      };
    },
    props: {
      handleClickOn(view, _pos, node, _nodePos, event) {
        // Tapping a tag searches for it.
        const target = event.target as HTMLElement;
        if (target.classList.contains('hashtag') && hooks.onTag) {
          hooks.onTag(target.textContent?.slice(1) ?? '');
          return true;
        }
        if (!view.editable && node.isText) {
          const mark = schema.marks.link.isInSet(node.marks);
          if (mark) {
            hooks.onLink(String(mark.attrs.href));
            return true;
          }
        }
        return false;
      },
    },
  });
}

const TAG = /(^|[\s(,;])(#[\p{L}][\p{L}\p{N}_\-/]*)/gu;

/** #tags look like tags (and tapping one searches for it). */
export function hashtags(): Plugin {
  const build = (doc: PMNode) => {
    const decos: Decoration[] = [];
    doc.descendants((node, pos, parent) => {
      if (!node.isText || parent?.type.spec.code || schema.marks.code.isInSet(node.marks) || schema.marks.link.isInSet(node.marks)) return;
      const text = node.text ?? '';
      TAG.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = TAG.exec(text))) {
        const from = pos + m.index + m[1].length;
        decos.push(Decoration.inline(from, from + m[2].length, { class: 'hashtag' }));
      }
    });
    return DecorationSet.create(doc, decos);
  };
  return new Plugin({
    state: {
      init: (_c, state) => build(state.doc),
      apply: (tr, old) => (tr.docChanged ? build(tr.doc) : old),
    },
    props: {
      decorations(state) {
        return this.getState(state);
      },
    },
  });
}
