import { EditorState, Plugin, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
import { Fragment, Slice, type Node as PMNode } from 'prosemirror-model';
import { history } from 'prosemirror-history';
import { gapCursor } from 'prosemirror-gapcursor';
import { dropCursor } from 'prosemirror-dropcursor';
import { tableEditing } from 'prosemirror-tables';
import { boundedDiff } from '../../../shared/textdiff';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { type BlockInfo, isBlank, type Model as ParsedModel, parseDocument, serializePlain, serializeWithRanges } from './markdown';
import { COMMANDS, type ToolbarState, toolbarState } from './commands';
import { keys } from './input';
import { hashtags, linkBubble, mathIntents, nodeViews, noteIntent, type ViewHooks } from './views';
import { currentMathEdit, preloadMathLive } from './mathedit';
import { autoLinks, joinLists, REMOTE, tidy } from './plugins';
import { schema } from './schema';

/**
 * The rich editor. It edits a ProseMirror document but its source of truth is Markdown in a
 * Y.Text, the same shared text the web app's Markdown editor edits, so the two can work on
 * one note at the same time:
 *
 * - a local edit is serialized (untouched blocks verbatim) and merged into the shared text
 *   through a private copy of it (the shadow), so edits made elsewhere meanwhile are kept;
 * - a remote edit is parsed, and only the blocks whose Markdown changed are replaced, as a
 *   minimal change, so the cursor stays where it was and a half-typed line isn't disturbed.
 */

const LOCAL = Symbol('rich-editor');

export interface Peer {
  clientId: number;
  name: string;
  color: string;
  /** Markdown offset of their cursor. */
  offset: number | null;
}

export interface RichEditorOptions extends Omit<ViewHooks, 'typeset'> {
  mount: HTMLElement;
  /** Collaborative: the note's shared text. */
  ytext?: Y.Text;
  /** Standalone: initial Markdown, with changes reported through onChange. */
  text?: string;
  readOnly?: boolean;
  awareness?: Awareness;
  typeset: ViewHooks['typeset'];
  onState?: (s: ToolbarState) => void;
  onChange?: (markdown: string) => void;
  onPeers?: (peers: Peer[]) => void;
  /** Pasted or dropped files (images): upload them and return what to insert. */
  onFiles?: (files: File[]) => Promise<Array<{ src: string; alt: string }>>;
  placeholder?: string;
  /** Room to keep around the cursor when scrolling to it (a toolbar over the bottom, say). */
  scrollMargin?: { top: number; bottom: number; left: number; right: number };
}

export interface RichEditor {
  view: EditorView;
  exec: (name: string, args?: Record<string, unknown>) => boolean;
  setReadOnly: (ro: boolean) => void;
  /** The note's Markdown, as the editor would write it now. */
  markdown: () => string;
  /** For tests: how each block will be written. */
  debug: () => string[];
  focus: () => void;
  destroy: () => void;
}

interface Model {
  info: WeakMap<PMNode, BlockInfo>;
  lead: string;
}

function placeholderPlugin(text: string): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        const doc = state.doc;
        if (doc.childCount !== 1 || !doc.firstChild!.isTextblock || doc.firstChild!.content.size) return null;
        return DecorationSet.create(doc, [Decoration.node(0, doc.firstChild!.nodeSize, { class: 'is-empty', 'data-placeholder': text })]);
      },
    },
  });
}

// ---------------------------------------------------------------- block bookkeeping

/**
 * After a local edit, every block that was edited in place keeps the spacing around it (and
 * the text it was read from, so undoing back to it writes exactly that text again).
 */
export function remapInfo(tr: Transaction, info: WeakMap<PMNode, BlockInfo>): void {
  const after: Array<{ node: PMNode; from: number; to: number }> = [];
  let pos = 0;
  tr.doc.forEach((node) => {
    after.push({ node, from: pos, to: pos + node.nodeSize });
    pos += node.nodeSize;
  });
  const byStart = new Map<number, number>();
  after.forEach((b, i) => byStart.set(b.from, i));
  pos = 0;
  tr.before.forEach((old) => {
    const end = pos + old.nodeSize;
    const inf = info.get(old);
    const a = tr.mapping.map(pos, -1);
    const b = tr.mapping.map(end, 1);
    pos = end;
    if (!inf) return;
    const i = byStart.get(a);
    if (i === undefined) return;
    let j = i;
    while (j < after.length && after[j].to < b) j++;
    if (j >= after.length || after[j].to !== b) return;
    const { src, gap, index } = inf;
    if (i === j) {
      const node = after[i].node;
      if (info.has(node)) return;
      const origin = inf.dirty ? inf.origin : old;
      info.set(node, origin && node.eq(origin) ? { src, gap, index } : { src, gap, index, dirty: true, origin });
      return;
    }
    // Split into several blocks: the first keeps the spacing before it, the last the spacing after.
    for (let k = i; k <= j; k++) if (info.has(after[k].node)) return;
    info.set(after[i].node, { src, gap: '\n\n', index, dirty: true });
    info.set(after[j].node, { src, gap, index, dirty: true });
  });
}

interface RemotePlan {
  from: number;
  to: number;
  nodes: PMNode[];
  /** The parsed blocks, in order, for the blocks the document will have. */
  infos: BlockInfo[];
  /** Index range of the current top-level blocks being replaced. */
  first: number;
  last: number;
}

/**
 * Which blocks a remote change replaces: those whose Markdown is different now. Blocks whose
 * text is the same stay as they are (with any trailing space being typed, or an empty
 * paragraph the cursor is in).
 */
export function planRemote(doc: PMNode, lastMarkdown: string, ranges: Array<[number, number]>, next: ParsedModel): RemotePlan {
  const olds: Array<{ from: number; to: number; text: string; index: number }> = [];
  let pos = 0;
  doc.forEach((node, _o, i) => {
    const r = ranges[i];
    const text = r ? lastMarkdown.slice(r[0], r[1]) : '';
    if (text) olds.push({ from: pos, to: pos + node.nodeSize, text, index: i });
    pos += node.nodeSize;
  });
  const news: Array<{ node: PMNode; inf: BlockInfo }> = [];
  next.doc.forEach((node) => {
    const inf = next.info.get(node);
    if (inf) news.push({ node, inf });
  });
  let p = 0;
  while (p < olds.length && p < news.length && olds[p].text === news[p].inf.src) p++;
  let s = 0;
  while (s < olds.length - p && s < news.length - p && olds[olds.length - 1 - s].text === news[news.length - 1 - s].inf.src) s++;
  const changed = olds.slice(p, olds.length - s);
  let from: number;
  let to: number;
  let first = -1;
  let last = -1;
  if (changed.length) {
    from = changed[0].from;
    to = changed[changed.length - 1].to;
    first = changed[0].index;
    last = changed[changed.length - 1].index;
  } else {
    from = to = p > 0 ? olds[p - 1].to : olds.length ? olds[0].from : 0;
  }
  let nodes = news.slice(p, news.length - s).map((n) => n.node);
  if (!nodes.length && from === 0 && to === doc.content.size) nodes = [schema.nodes.paragraph.create()];
  return { from, to, nodes, infos: news.map((n) => n.inf), first, last };
}

// ---------------------------------------------------------------- presence

const presenceKey = 'presence';

function blockAt(ranges: Array<[number, number]>, offset: number): number {
  let lo = 0;
  let hi = ranges.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid][0] <= offset) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/**
 * A block's text as the editor shows it, a character at a time, with the document position
 * of each: lines (and the boundaries between paragraphs, list items and table cells) are "\n",
 * pictures and formulas one placeholder character. Lined up with the block's Markdown, it says
 * where a place in one is in the other.
 */
function plainOf(node: PMNode, start: number): { text: string; pos: number[]; end: number } {
  let text = '';
  const pos: number[] = [];
  let end = start + (node.isLeaf ? 0 : 1);
  let any = false;
  const textblock = (tb: PMNode, at: number) => {
    // `at` is the position just before the textblock.
    if (any) {
      text += '\n';
      pos.push(end);
    }
    any = true;
    tb.forEach((child, off) => {
      const p = at + 1 + off;
      if (child.isText) {
        const t = child.text ?? '';
        text += t;
        for (let k = 0; k < t.length; k++) pos.push(p + k);
      } else {
        text += child.type === schema.nodes.hard_break ? '\n' : '\uFFFC';
        pos.push(p);
      }
    });
    end = at + 1 + tb.content.size;
  };
  if (node.isTextblock) textblock(node, start);
  else
    node.descendants((n, p) => {
      if (!n.isTextblock) return true;
      textblock(n, start + 1 + p);
      return false;
    });
  return { text, pos, end };
}

/**
 * Walks a block's Markdown alongside its text: a character of Markdown that is the next
 * character of the text moves both on; anything else (markup, addresses, escapes) is skipped.
 * Calls `stop` before each character of Markdown; stops when it returns true.
 */
function walk(md: string, plain: string, stop: (i: number, j: number) => boolean): void {
  let j = 0;
  for (let i = 0; i <= md.length; i++) {
    if (stop(i, j) || i === md.length) return;
    const c = md[i];
    if (c === plain[j]) j++;
    // Table cells sit side by side on one line of Markdown.
    else if (plain[j] === '\n' && c !== '\n' && plain[j + 1] === c) j += 2;
  }
}

/** Where a Markdown offset is in the document. `text` is the Markdown that `ranges` are in. */
export function mdOffsetToPos(doc: PMNode, ranges: Array<[number, number]>, offset: number, text?: string): number {
  if (!ranges.length || !doc.childCount) return 0;
  const i = Math.min(blockAt(ranges, offset), doc.childCount - 1);
  let start = 0;
  for (let k = 0; k < i; k++) start += doc.child(k).nodeSize;
  const node = doc.child(i);
  const [a, b] = ranges[i];
  if (text !== undefined && b <= text.length) {
    const plain = plainOf(node, start);
    if (!plain.text) return start + (node.isLeaf ? 0 : 1);
    const upto = Math.max(0, Math.min(b, offset) - a);
    let at = 0;
    walk(text.slice(a, b), plain.text, (i2, j) => {
      at = j;
      return i2 >= upto;
    });
    return at < plain.pos.length ? plain.pos[at] : plain.end;
  }
  // Without the text: about the right place in the block.
  const frac = b > a ? Math.min(1, Math.max(0, (offset - a) / (b - a))) : 0;
  const inner = Math.round(frac * node.content.size);
  return Math.min(start + node.nodeSize - 1, start + (node.isLeaf ? 0 : 1) + inner);
}

/** The inverse, for telling others where our cursor is. */
export function posToMdOffset(doc: PMNode, ranges: Array<[number, number]>, pos: number, text?: string): number {
  let start = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const node = doc.child(i);
    const end = start + node.nodeSize;
    if (pos < end || i === doc.childCount - 1) {
      const [a, b] = ranges[i] ?? [0, 0];
      if (text !== undefined && b <= text.length) {
        const plain = plainOf(node, start);
        // The first character at or after the cursor; the cursor goes just before it in the Markdown.
        let target = plain.pos.findIndex((p) => p >= pos);
        if (target < 0) target = plain.pos.length;
        if (target === 0) return a + (plain.text ? leading(text.slice(a, b), plain.text) : 0);
        let found = b;
        walk(text.slice(a, b), plain.text, (i2, j) => {
          if (j < target) return false;
          found = a + i2;
          return true;
        });
        return found;
      }
      const frac = node.content.size ? Math.min(1, Math.max(0, (pos - start - 1) / node.content.size)) : 0;
      return Math.round(a + frac * (b - a));
    }
    start = end;
  }
  return 0;
}

/** How much markup comes before a block's first character ("- [ ] ", "## "…). */
function leading(md: string, plain: string): number {
  let at = 0;
  walk(md, plain, (i, j) => {
    at = i;
    return j > 0;
  });
  return Math.max(0, at - 1);
}

function presencePlugin(getPeers: () => Array<{ pos: number; name: string; color: string; clientId: number }>): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        const peers = getPeers();
        if (!peers.length) return null;
        const decos: Decoration[] = [];
        for (const p of peers) {
          const pos = Math.max(0, Math.min(state.doc.content.size, p.pos));
          decos.push(
            Decoration.widget(
              pos,
              () => {
                const caret = document.createElement('span');
                caret.className = 'peer-caret';
                caret.style.setProperty('--peer', p.color);
                const label = document.createElement('span');
                label.className = 'peer-name';
                label.textContent = p.name;
                caret.appendChild(label);
                return caret;
              },
              { key: `peer-${p.clientId}-${p.color}`, side: 1, ignoreSelection: true },
            ),
          );
        }
        return DecorationSet.create(state.doc, decos);
      },
    },
  });
}

// ---------------------------------------------------------------- clipboard

/** Copy as Markdown, so pasting into the Markdown editor or another app keeps the formatting. */
function sliceToMarkdown(slice: Slice): string {
  try {
    let content = slice.content;
    if (content.firstChild?.isInline) content = Fragment.from(schema.nodes.paragraph.create(null, content));
    const doc = schema.nodes.doc.createAndFill(null, content);
    if (doc) return serializePlain(doc).replace(/\n+$/, '');
  } catch {
    /* fall through to plain text */
  }
  return slice.content.textBetween(0, slice.content.size, '\n\n');
}

/** Pasted plain text is read as Markdown: it usually is (notes, the Markdown editor). */
function markdownToSlice(text: string): Slice {
  const parsed = parseDocument(text.replace(/\r\n?/g, '\n'));
  const nodes: PMNode[] = [];
  parsed.doc.forEach((n) => {
    if (n.type !== schema.nodes.front_matter) nodes.push(n);
  });
  if (nodes.length === 1 && nodes[0].type === schema.nodes.paragraph) return new Slice(nodes[0].content, 0, 0);
  return new Slice(Fragment.from(nodes), 1, 1);
}

// ---------------------------------------------------------------- the editor

export function createRichEditor(opts: RichEditorOptions): RichEditor {
  const ytext = opts.ytext;
  // The shadow is the shared text as this editor last saw it. Local edits go into it and are
  // merged from there into the real one, so edits that arrived meanwhile aren't overwritten.
  const shadowDoc = ytext ? new Y.Doc() : null;
  if (ytext && shadowDoc) Y.applyUpdate(shadowDoc, Y.encodeStateAsUpdate(ytext.doc!));
  let name = 'content';
  if (ytext) for (const [k, v] of ytext.doc!.share) if ((v as unknown) === ytext) name = k;
  const shadow = shadowDoc?.getText(name) ?? null;
  const initial = shadow ? shadow.toString() : (opts.text ?? '');
  const parsed = parseDocument(initial);
  const model: Model = { info: parsed.info, lead: parsed.lead };
  let readOnly = !!opts.readOnly;
  let destroyed = false;
  let lastMarkdown = initial;
  let ranges: Array<[number, number]> = serializeWithRanges({ doc: parsed.doc, ...model }).ranges;
  let peers: Array<{ pos: number; name: string; color: string; clientId: number }> = [];

  const hooks: ViewHooks = {
    resolveSrc: opts.resolveSrc,
    onWiki: opts.onWiki,
    onLink: opts.onLink,
    onEditLink: opts.onEditLink,
    onTag: opts.onTag,
    typeset: opts.typeset,
  };

  const plugins: Plugin[] = [
    mathIntents(),
    ...keys(),
    history({ newGroupDelay: 600 }),
    gapCursor(),
    dropCursor(),
    tableEditing(),
    joinLists(),
    tidy(),
    autoLinks(),
    hashtags(),
    linkBubble(hooks),
    placeholderPlugin(opts.placeholder ?? 'Start writing'),
    presencePlugin(() => peers),
  ];

  const state = EditorState.create({ schema, doc: parsed.doc, plugins });

  const serialize = (doc: PMNode) => serializeWithRanges({ doc, info: model.info, lead: model.lead });

  const pushLocal = (doc: PMNode) => {
    const out = serialize(doc);
    ranges = out.ranges;
    const md = out.text;
    if (md === lastMarkdown) return;
    const base = lastMarkdown;
    lastMarkdown = md;
    if (ytext && shadow && shadowDoc) {
      if (shadow.toString() !== base) {
        // Can't happen; if it does, the shadow is rebuilt from what the editor shows.
        console.warn('dogear: editor and shadow text disagree; rewriting');
      }
      const cur = shadow.toString();
      shadowDoc.transact(() => {
        let pos = 0;
        for (const [op, str] of boundedDiff(cur, md)) {
          if (op === 0) pos += str.length;
          else if (op === -1) shadow.delete(pos, str.length);
          else {
            shadow.insert(pos, str);
            pos += str.length;
          }
        }
      });
      const update = Y.encodeStateAsUpdate(shadowDoc, Y.encodeStateVector(ytext.doc!));
      Y.applyUpdate(ytext.doc!, update, LOCAL);
    }
    opts.onChange?.(md);
  };

  const view: EditorView = new EditorView(opts.mount, {
    state,
    nodeViews: nodeViews(hooks),
    editable: () => !readOnly,
    scrollMargin: opts.scrollMargin ?? 5,
    scrollThreshold: opts.scrollMargin ? { top: 0, bottom: opts.scrollMargin.bottom, left: 0, right: 0 } : 0,
    attributes: { class: 'rich-doc', spellcheck: 'true', autocapitalize: 'sentences', 'aria-label': 'Note', role: 'textbox', 'aria-multiline': 'true' },
    clipboardTextSerializer: sliceToMarkdown,
    clipboardTextParser: (text, _ctx, plain) => (plain ? new Slice(Fragment.from(schema.text(text)), 0, 0) : markdownToSlice(text)),
    transformPastedHTML: (html) => html.replace(/<img[^>]+src=["']?data:[^>]*>/gi, ''),
    handlePaste(_view, event) {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (!files.length || !opts.onFiles) return false;
      void insertFiles(files);
      return true;
    },
    handleDrop(_view, event) {
      const files = Array.from((event as DragEvent).dataTransfer?.files ?? []);
      if (!files.length || !opts.onFiles) return false;
      void insertFiles(files);
      return true;
    },
    dispatchTransaction(tr: Transaction) {
      if (destroyed) return;
      const { state: next, transactions } = view.state.applyTransaction(tr);
      // Other people's cursors stay with the text around them.
      for (const t of transactions) if (t.docChanged && peers.length) peers = peers.map((p) => ({ ...p, pos: t.mapping.map(p.pos, 1) }));
      view.updateState(next);
      const local = transactions.filter((t) => t.docChanged && !t.getMeta(REMOTE));
      for (const t of local) remapInfo(t, model.info);
      if (local.length) pushLocal(next.doc);
      if (transactions.some((t) => t.docChanged || t.selectionSet)) {
        opts.onState?.(toolbarState(next));
        // After someone else's edit our cursor is sent once the Markdown has caught up with it
        // (at the end of applyRemote); before that its place in the Markdown can't be worked out.
        if (transactions.some((t) => !t.getMeta(REMOTE))) sendCursor();
      }
    },
  });

  const insertFiles = async (files: File[]) => {
    try {
      const items = (await opts.onFiles?.(files)) ?? [];
      for (const it of items) COMMANDS.image({ src: it.src, alt: it.alt })(view.state, view.dispatch, view);
    } catch (e) {
      console.warn('dogear: upload failed', e);
    }
  };

  // ---------------------------------------------------------------- remote edits

  let pending = false;
  const later = () => {
    if (pending || destroyed) return;
    pending = true;
    setTimeout(applyRemote, 150);
  };

  const applyRemote = () => {
    pending = false;
    if (!ytext || !shadow || !shadowDoc || destroyed) return;
    const md = ytext.toString();
    if (md === lastMarkdown) {
      Y.applyUpdate(shadowDoc, Y.encodeStateAsUpdate(ytext.doc!, Y.encodeStateVector(shadowDoc)));
      return;
    }
    const next = parseDocument(md);
    const doc = view.state.doc;
    const plan = planRemote(doc, lastMarkdown, ranges, next);
    if (view.composing && plan.first >= 0) {
      // Don't change the line being typed with the keyboard's word suggestions: wait.
      const head = view.state.selection.head;
      let start = 0;
      let at = -1;
      doc.forEach((n, _o, i) => {
        if (head >= start && head <= start + n.nodeSize) at = at < 0 ? i : at;
        start += n.nodeSize;
      });
      if (at >= plan.first && at <= plan.last) {
        later();
        return;
      }
    }
    Y.applyUpdate(shadowDoc, Y.encodeStateAsUpdate(ytext.doc!, Y.encodeStateVector(shadowDoc)));

    const replacement = Fragment.from(plan.nodes);
    const old = doc.content.cut(plan.from, plan.to);
    let tr = view.state.tr;
    const start = old.findDiffStart(replacement);
    if (start !== null) {
      if (!replacement.size) tr.delete(plan.from, plan.to);
      else if (!old.size) tr.insert(plan.from, replacement);
      else {
        const end = old.findDiffEnd(replacement)!;
        let endA = end.a;
        let endB = end.b;
        const overlap = start - Math.min(endA, endB);
        if (overlap > 0) {
          endA += overlap;
          endB += overlap;
        }
        try {
          tr.replace(plan.from + start, plan.from + endA, schema.nodes.doc.create(null, replacement).slice(start, endB));
        } catch {
          tr = view.state.tr;
        }
        const size = doc.content.size - (plan.to - plan.from) + replacement.size;
        if (!tr.docChanged || tr.doc.content.size !== size || !tr.doc.content.cut(plan.from, plan.from + replacement.size).eq(replacement)) {
          tr = view.state.tr.replaceWith(plan.from, plan.to, replacement);
        }
      }
      tr.setMeta(REMOTE, true).setMeta('addToHistory', false);
      view.dispatch(tr);
    }

    // Every block with Markdown now matches the parsed text: remember where each came from.
    const fresh = new WeakMap<PMNode, BlockInfo>();
    let k = 0;
    view.state.doc.forEach((n) => {
      if (isBlank(n)) return;
      if (k < plan.infos.length) fresh.set(n, plan.infos[k]);
      k++;
    });
    model.info = fresh;
    model.lead = next.lead;
    let out = serialize(view.state.doc);
    if (k !== plan.infos.length || out.text !== md) {
      // The careful way didn't work out (it shouldn't happen): take the text as it is.
      console.warn('dogear: remote change applied in full');
      const all = view.state.tr.replaceWith(0, view.state.doc.content.size, next.doc.content);
      all.setMeta(REMOTE, true).setMeta('addToHistory', false);
      view.dispatch(all);
      model.info = new WeakMap();
      view.state.doc.forEach((n, _o, i) => {
        const inf = next.info.get(next.doc.child(i));
        if (inf) model.info.set(n, inf);
      });
      out = serialize(view.state.doc);
    }
    lastMarkdown = md;
    ranges = out.ranges;
    updatePeers();
    sendCursor();
  };

  const observer = (_e: Y.YTextEvent, tr: Y.Transaction) => {
    if (tr.origin === LOCAL || pending) return;
    pending = true;
    queueMicrotask(applyRemote);
  };
  ytext?.observe(observer);

  // ---------------------------------------------------------------- presence

  const sendCursor = () => {
    const a = opts.awareness;
    if (!a || !ytext || readOnly) return;
    const sel = view.state.selection;
    const anchor = posToMdOffset(view.state.doc, ranges, sel.anchor, lastMarkdown);
    const head = posToMdOffset(view.state.doc, ranges, sel.head, lastMarkdown);
    // Our offsets are in the text as we last wrote it; the shared text may have moved on.
    const len = ytext.length;
    a.setLocalStateField('cursor', {
      anchor: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, Math.min(anchor, len))),
      head: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, Math.min(head, len))),
    });
  };

  const updatePeers = () => {
    const a = opts.awareness;
    if (!a || !ytext || destroyed) return;
    const ydoc = ytext.doc!;
    const out: Peer[] = [];
    const marks: typeof peers = [];
    for (const [clientId, st] of a.getStates()) {
      if (clientId === ydoc.clientID) continue;
      const s = st as { user?: { name?: string; color?: string }; cursor?: { head?: unknown } };
      if (!s.user?.name) continue;
      let offset: number | null = null;
      if (s.cursor?.head) {
        try {
          const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(s.cursor.head), ydoc);
          if (abs && abs.type === ytext) offset = abs.index;
        } catch {
          offset = null;
        }
      }
      const color = s.user.color ?? '#c2410c';
      out.push({ clientId, name: s.user.name, color, offset });
      if (offset !== null) marks.push({ clientId, name: s.user.name, color, pos: mdOffsetToPos(view.state.doc, ranges, offset, lastMarkdown) });
    }
    peers = marks;
    view.dispatch(view.state.tr.setMeta('presence', true));
    opts.onPeers?.(out);
  };
  opts.awareness?.on('change', updatePeers);

  opts.onState?.(toolbarState(view.state));
  // The formula editor is big: it loads while nothing else is going on, so a formula opens at once.
  if (!readOnly) preloadMathLive();

  return {
    view,
    exec(name, args = {}) {
      const make = COMMANDS[name];
      if (!make || readOnly) return false;
      // Undoing back to a formula selects it without opening it.
      noteIntent(view, name === 'undo' || name === 'redo' ? { kind: 'quiet' } : null);
      try {
        const ok = make(args)(view.state, view.dispatch, view);
        // A formula just put in is being typed (the keyboard is the formula's).
        if (!currentMathEdit()?.editing) view.focus();
        return ok;
      } catch (e) {
        console.warn(`dogear: ${name} failed`, e);
        return false;
      }
    },
    setReadOnly(ro) {
      readOnly = ro;
      view.setProps({ editable: () => !readOnly });
      if (!ro) preloadMathLive();
    },
    markdown: () => serialize(view.state.doc).text,
    debug: () => {
      const out: string[] = [];
      view.state.doc.forEach((n) => {
        const inf = model.info.get(n);
        out.push(`${n.type.name}:${inf ? (inf.dirty ? 'dirty' : 'clean') : 'none'}:${n.textContent.slice(0, 20)}`);
      });
      return out;
    },
    focus: () => {
      if (!currentMathEdit()?.editing) view.focus();
    },
    destroy() {
      destroyed = true;
      ytext?.unobserve(observer);
      opts.awareness?.off('change', updatePeers);
      opts.awareness?.setLocalStateField('cursor', null);
      shadowDoc?.destroy();
      view.destroy();
    },
  };
}

export { presenceKey };
