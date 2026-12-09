import type { Node as PMNode } from 'prosemirror-model';
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView, type NodeView } from 'prosemirror-view';
import { schema, wikiLabel, wikiTarget } from './schema';
import { type Entry, MathEdit } from './mathedit';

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

/**
 * How a formula came to be selected, which decides what happens: tapped or arrowed into, it
 * opens to be edited (with the caret where it was tapped, or on the side it was entered from);
 * selected on the way to deleting it, by undo, or by dropping it, it's only highlighted.
 */
type Intent = { kind: 'arrow'; side: 'start' | 'end' } | { kind: 'point'; x: number; y: number } | { kind: 'quiet' };

const intents = new WeakMap<EditorView, { intent: Intent; at: number }>();

/** Says how the next formula selected is meant (null: nothing in particular). */
export function noteIntent(view: EditorView, intent: Intent | null): void {
  if (intent) intents.set(view, { intent, at: Date.now() });
  else intents.delete(view);
}

function takeIntent(view: EditorView): Intent | null {
  const i = intents.get(view);
  intents.delete(view);
  // A formula is selected in the same moment as the key or tap that selects it.
  return i && Date.now() - i.at < 200 ? i.intent : null;
}

/** Notes which way the caret is going, for the formula it may land on. */
export function mathIntents(): Plugin {
  return new Plugin({
    props: {
      handleKeyDown(view, e) {
        const k = e.key;
        const mod = e.metaKey || e.ctrlKey;
        if (k === 'ArrowLeft' || k === 'ArrowUp') noteIntent(view, { kind: 'arrow', side: 'end' });
        else if (k === 'ArrowRight' || k === 'ArrowDown') noteIntent(view, { kind: 'arrow', side: 'start' });
        else if (k === 'Backspace' || k === 'Delete' || (mod && /^[zy]$/i.test(k))) noteIntent(view, { kind: 'quiet' });
        else noteIntent(view, null);
        return false;
      },
      handleDOMEvents: {
        mousedown(view) {
          noteIntent(view, null);
          return false;
        },
      },
      handleDrop(view) {
        noteIntent(view, { kind: 'quiet' });
        return false;
      },
    },
  });
}

class MathView implements NodeView {
  dom: HTMLElement;
  private preview: HTMLElement;
  private edit: MathEdit | null = null;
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
      if (this.edit) {
        // Around the math field (not in it): stay in the formula.
        if (!this.edit.contains(e.target)) e.preventDefault();
        return;
      }
      if (e.button !== 0) return;
      e.preventDefault();
      const pos = this.getPos();
      if (pos === undefined || !this.view.editable) return;
      const sel = this.view.state.selection;
      if (sel instanceof NodeSelection && sel.from === pos) {
        // Already selected (on the way to being deleted, say): open it.
        this.open({ x: e.clientX, y: e.clientY });
        return;
      }
      noteIntent(this.view, { kind: 'point', x: e.clientX, y: e.clientY });
      this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)));
    });
  }

  private render(tex: string) {
    this.tex = tex;
    if (!tex.trim()) {
      this.preview.textContent = this.block ? 'Empty formula' : 'formula';
      this.preview.classList.add('math-empty');
      return;
    }
    this.preview.classList.remove('math-empty');
    this.hooks.typeset(this.preview, tex, this.block || !!this.node.attrs.display);
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    const display = !!node.attrs.display !== !!this.node.attrs.display;
    this.node = node;
    const tex = String(node.attrs.tex ?? '');
    if (this.edit?.editing) this.edit.changedElsewhere(tex);
    else if (tex !== this.tex || display) this.render(tex);
    return true;
  }

  selectNode() {
    this.dom.classList.add('selected');
    if (!this.view.editable) return;
    const intent = takeIntent(this.view);
    if (intent?.kind === 'quiet') return;
    this.open(intent?.kind === 'arrow' ? { side: intent.side } : intent?.kind === 'point' ? { x: intent.x, y: intent.y } : { side: 'end' });
  }

  deselectNode() {
    this.dom.classList.remove('selected');
    this.stopEditing();
  }

  private open(entry: Entry) {
    if (this.edit?.editing) return;
    this.edit = new MathEdit(
      {
        view: this.view,
        dom: this.dom,
        preview: this.preview,
        display: this.block || !!this.node.attrs.display,
        block: this.block,
        tex: () => String(this.node.attrs.tex ?? ''),
        commit: (tex) => this.commit(tex),
        leave: (side, focus) => this.leave(side, focus),
        remove: () => this.remove(),
        render: (tex) => this.render(tex),
        typeset: this.hooks.typeset,
      },
      entry,
    );
  }

  private stopEditing() {
    const e = this.edit;
    this.edit = null;
    e?.close();
  }

  /** The formula as it's typed, into the note (so everyone editing it sees it too). Only the
   * formula's attribute changes: the selection (and so the open editor) stays as it is. */
  private commit(tex: string) {
    const pos = this.getPos();
    if (pos === undefined || tex === this.node.attrs.tex || this.view.isDestroyed) return;
    if (this.view.state.doc.nodeAt(pos) !== this.node) return;
    this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, 'tex', tex));
  }

  /** The caret next to the formula: before or after it, in the text (a new line if there's none). */
  private leave(side: 'before' | 'after', focus: boolean) {
    const pos = this.getPos();
    if (pos === undefined) return;
    const { state } = this.view;
    let tr = state.tr;
    const after = pos + this.node.nodeSize;
    if (!this.block) {
      tr.setSelection(TextSelection.create(tr.doc, side === 'after' ? after : pos));
    } else {
      const before = side === 'before' ? Selection.findFrom(tr.doc.resolve(pos), -1, true) : null;
      if (before) tr.setSelection(before);
      else {
        if (after >= tr.doc.content.size || !tr.doc.resolve(after).nodeAfter?.isTextblock) tr = tr.insert(after, N.paragraph.create());
        tr.setSelection(TextSelection.create(tr.doc, after + 1));
      }
    }
    this.view.dispatch(tr.scrollIntoView());
    if (focus) this.view.focus();
  }

  private remove() {
    const pos = this.getPos();
    if (pos === undefined) return;
    const { state } = this.view;
    const end = pos + this.node.nodeSize;
    let tr = state.tr;
    // A note is never left with nothing in it: the last formula becomes an empty line.
    if (this.block && state.doc.childCount === 1) tr = tr.replaceWith(pos, end, N.paragraph.create());
    else tr = tr.delete(pos, end);
    const at = tr.doc.resolve(Math.min(tr.mapping.map(pos, -1), tr.doc.content.size));
    const sel = Selection.findFrom(at, -1, true) ?? Selection.findFrom(at, 1, true);
    if (sel) tr.setSelection(sel);
    this.view.dispatch(tr.scrollIntoView());
    this.view.focus();
  }

  stopEvent(e: Event) {
    return !!this.edit?.editing && (this.edit.contains(e.target) || e.type.startsWith('mouse') || e.type.startsWith('pointer') || e.type.startsWith('touch'));
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    this.stopEditing();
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
