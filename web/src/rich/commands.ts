import { type Command, EditorState, NodeSelection, TextSelection, type Transaction } from 'prosemirror-state';
import type { MarkType, Node as PMNode, NodeType, ResolvedPos } from 'prosemirror-model';
import { chainCommands, exitCode, lift, setBlockType, splitBlock, toggleMark, wrapIn } from 'prosemirror-commands';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { redo, redoDepth, undo, undoDepth } from 'prosemirror-history';
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  isInTable,
} from 'prosemirror-tables';
import { schema } from './schema';

const N = schema.nodes;
const M = schema.marks;

/**
 * The state after a transaction, without running plugins. Commands built from other commands
 * use it: plugins' own follow-up changes (joining lists, linking addresses) come once, at the end.
 */
function applied(state: EditorState, tr: Transaction): EditorState {
  return EditorState.create({ schema: state.schema, doc: tr.doc, selection: tr.selection, storedMarks: tr.storedMarks ?? undefined });
}

// ---------------------------------------------------------------- Enter

/**
 * Enter starts a new line, like in Evernote, and Enter on an empty line starts a new
 * paragraph. In Markdown that's a line break and a blank line, which is also how Joplin
 * notes are written, so what you see is what's in the file.
 */
export const enterLineBreak: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type !== N.paragraph) return false;
  // In a list item, Enter makes the next item.
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === N.list_item) return false;
  if ($from.parent.type.spec.code) return false;
  const before = $from.nodeBefore;
  if (before && before.type === N.hard_break) {
    // Second Enter: the line break becomes a paragraph break.
    if (dispatch) {
      const tr = state.tr.delete($from.pos - before.nodeSize, $from.pos);
      const pos = tr.mapping.map($from.pos);
      tr.split(pos);
      dispatch(tr.scrollIntoView());
    }
    return true;
  }
  if ($from.parentOffset === 0) {
    // At the start of a line: open a new paragraph above.
    if (dispatch) dispatch(state.tr.split($from.pos).scrollIntoView());
    return true;
  }
  if (dispatch) dispatch(state.tr.replaceSelectionWith(N.hard_break.create({ markup: '\n' })).scrollIntoView());
  return true;
};

export const insertHardBreak: Command = chainCommands(exitCode, (state, dispatch, view) => {
  // A heading is one line: Shift+Enter there starts a new block, like Enter.
  if (state.selection.$from.parent.type === N.heading) return exitHeading(state, dispatch) || splitBlock(state, dispatch, view);
  if (dispatch) dispatch(state.tr.replaceSelectionWith(N.hard_break.create({ markup: '\n' })).scrollIntoView());
  return true;
});

/** Enter in a heading starts a normal paragraph after it. */
export const exitHeading: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type !== N.heading || $from.parentOffset !== $from.parent.content.size) return false;
  if (dispatch) {
    const after = $from.after();
    const tr = state.tr.insert(after, N.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/** Enter in a list: a new item (a new unchecked task in a checklist); Enter on an empty item leaves the list. */
export const enterInList: Command = (state, dispatch) => {
  const { $from } = state.selection;
  let item: PMNode | null = null;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type === N.list_item) {
      item = $from.node(d);
      break;
    }
  }
  if (!item) return false;
  if ($from.parent.content.size === 0 && item.childCount === 1) return liftListItem(N.list_item)(state, dispatch);
  const checked = item.attrs.checked;
  return splitListItem(N.list_item, checked === null ? undefined : { checked: false })(state, dispatch);
};

// ---------------------------------------------------------------- lines

/**
 * Lines are separated by line breaks inside a paragraph. Block formatting (heading, list,
 * quote) applies to the lines you're on, so first those lines become paragraphs of their own.
 */
export function isolateLines(state: EditorState, inside = true): Transaction | null {
  const { from, to } = state.selection;
  const cuts: number[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type !== N.paragraph) return true;
    const breaks: number[] = [];
    node.forEach((child, off) => {
      if (child.type === N.hard_break) breaks.push(pos + 1 + off);
    });
    const before = breaks.filter((b) => b < from).pop();
    const after = breaks.find((b) => b >= to);
    if (before !== undefined) cuts.push(before);
    if (inside) cuts.push(...breaks.filter((b) => b >= from && b < to));
    if (after !== undefined) cuts.push(after);
    return false;
  });
  if (!cuts.length) return null;
  const tr = state.tr;
  for (const b of [...new Set(cuts)].sort((a, c) => c - a)) {
    tr.delete(b, b + 1);
    tr.split(b);
  }
  return tr;
}

/** Runs a block command on the current lines, as one step (one undo). */
export function lineScoped(cmd: Command, inside = true): Command {
  return (state, dispatch, view) => {
    const tr = isolateLines(state, inside);
    if (!tr) return cmd(state, dispatch, view);
    const next = applied(state, tr);
    if (!dispatch) return cmd(next);
    return cmd(next, (tr2) => {
      for (const step of tr2.steps) tr.step(step);
      tr.setSelection(tr2.selection.getBookmark().resolve(tr.doc));
      if (tr2.storedMarks) tr.setStoredMarks(tr2.storedMarks);
      dispatch(tr.scrollIntoView());
    }, view);
  };
}

/** Code block from the current lines: line breaks become newlines in the code. */
export const toggleCodeLines: Command = (state, dispatch, view) => {
  if (state.selection.$from.parent.type === N.code_block) return setBlockType(N.paragraph)(state, dispatch, view);
  const { $from: f, $to: t } = state.selection;
  if (!f.parent.isTextblock || !t.parent.isTextblock) return false;
  return lineScoped((s, d) => {
    const { $from, $to } = s.selection;
    if (!$from.parent.isTextblock || !$to.parent.isTextblock) return false;
    const tr = s.tr;
    const start = $from.before($from.depth);
    const end = $to.after($to.depth);
    const breaks: number[] = [];
    s.doc.nodesBetween(start, end, (n, pos) => {
      if (n.type === N.hard_break) breaks.push(pos);
    });
    for (const b of breaks.reverse()) tr.replaceWith(b, b + 1, schema.text('\n'));
    const ns = applied(s, tr);
    return setBlockType(N.code_block)(ns, (tr2) => {
      for (const step of tr2.steps) tr.step(step);
      tr.setSelection(tr2.selection.getBookmark().resolve(tr.doc));
      d?.(tr);
    });
  }, false)(state, dispatch, view);
};

// ---------------------------------------------------------------- marks

function markActive(state: EditorState, type: MarkType): boolean {
  const { from, $from, to, empty } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks || $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}

export function toggle(type: MarkType): Command {
  return toggleMark(type, undefined, { removeWhenPresent: true });
}

// ---------------------------------------------------------------- blocks

function inList(state: EditorState): { type: NodeType; task: boolean; depth: number } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type === N.bullet_list || n.type === N.ordered_list) {
      const item = $from.node(d + 1);
      return { type: n.type, task: !!item && item.type === N.list_item && item.attrs.checked !== null, depth: d };
    }
  }
  return null;
}

function setItemsChecked($from: ResolvedPos, tr: Transaction, listDepth: number, value: boolean | null): void {
  const list = $from.node(listDepth);
  const start = $from.before(listDepth) + 1;
  let pos = start;
  list.forEach((item) => {
    if (item.type === N.list_item) tr.setNodeMarkup(pos, undefined, { ...item.attrs, checked: value });
    pos += item.nodeSize;
  });
}

/** Bulleted, numbered or checklist: turns the list on, switches its kind, or turns it off. */
export function toggleList(kind: 'bullet' | 'ordered' | 'task'): Command {
  return (state, dispatch) => {
    const current = inList(state);
    const wantType = kind === 'ordered' ? N.ordered_list : N.bullet_list;
    const wantTask = kind === 'task';
    if (current && current.type === wantType && current.task === wantTask) return liftListItem(N.list_item)(state, dispatch);
    if (current) {
      if (!dispatch) return true;
      const tr = state.tr;
      const listPos = state.selection.$from.before(current.depth);
      if (current.type !== wantType) tr.setNodeMarkup(listPos, wantType, wantType === N.ordered_list ? { order: 1, tight: true, delim: '.' } : { tight: true, bullet: '-' });
      setItemsChecked(state.selection.$from, tr, current.depth, wantTask ? false : null);
      dispatch(tr);
      return true;
    }
    // A list item starts with a paragraph: headings become text first, as in Evernote.
    const t = state.tr;
    const { from, to } = state.selection;
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type === N.heading) t.setNodeMarkup(pos, N.paragraph);
      return !node.isTextblock;
    });
    const base = t.docChanged ? applied(state, t) : state;
    let wrapped: Transaction | null = null;
    wrapInList(wantType)(base, (w) => {
      wrapped = w;
    });
    if (!wrapped) return false;
    if (!dispatch) return true;
    const w = wrapped as Transaction;
    for (const step of w.steps) t.step(step);
    t.setSelection(w.selection.getBookmark().resolve(t.doc));
    if (wantTask) {
      const after = applied(base, w);
      const l = inList(after);
      if (l) setItemsChecked(after.selection.$from, t, l.depth, false);
    }
    dispatch(t.scrollIntoView());
    return true;
  };
}

export function setHeading(level: number): Command {
  return (state, dispatch) => {
    const { $from } = state.selection;
    if ($from.parent.type === N.heading && $from.parent.attrs.level === level) return setBlockType(N.paragraph)(state, dispatch);
    return setBlockType(N.heading, { level })(state, dispatch);
  };
}

export const setParagraph: Command = setBlockType(N.paragraph);

export const toggleQuote: Command = (state, dispatch) => {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === N.blockquote) return lift(state, dispatch);
  return wrapIn(N.blockquote)(state, dispatch);
};

export const toggleCodeBlock: Command = (state, dispatch) => {
  if (state.selection.$from.parent.type === N.code_block) return setBlockType(N.paragraph)(state, dispatch);
  return setBlockType(N.code_block)(state, dispatch);
};

export const indent: Command = (state, dispatch) => sinkListItem(N.list_item)(state, dispatch);
export const outdent: Command = (state, dispatch) => liftListItem(N.list_item)(state, dispatch);

function insertBlock(node: PMNode, select: 'after' | 'node' = 'after'): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const { $from } = state.selection;
    let tr = state.tr;
    let pos: number;
    if ($from.parent.isTextblock && $from.parent.content.size === 0 && $from.depth === 1) {
      pos = $from.before();
      tr = tr.replaceWith(pos, $from.after(), node);
    } else {
      pos = $from.depth === 0 ? $from.pos : $from.after(1);
      tr = tr.insert(pos, node);
    }
    if (select === 'node' && node.isAtom) tr.setSelection(NodeSelection.create(tr.doc, pos));
    else {
      const after = pos + node.nodeSize;
      if (after >= tr.doc.content.size || !tr.doc.resolve(after).nodeAfter?.isTextblock) tr.insert(after, N.paragraph.create());
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, after + 1))));
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}

export const insertRule: Command = (state, dispatch) => insertBlock(N.horizontal_rule.create())(state, dispatch);

export function insertTable(rows = 3, cols = 3): Command {
  return (state, dispatch) => {
    const header = N.table_row.create(null, Array.from({ length: cols }, () => N.table_header.create()));
    const body = Array.from({ length: Math.max(1, rows - 1) }, () => N.table_row.create(null, Array.from({ length: cols }, () => N.table_cell.create())));
    const table = N.table.create(null, [header, ...body]);
    if (!dispatch) return true;
    const { $from } = state.selection;
    const pos = $from.depth === 0 ? $from.pos : $from.after(1);
    const tr = state.tr.insert(pos, table);
    if (pos + table.nodeSize >= tr.doc.content.size) tr.insert(pos + table.nodeSize, N.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, pos + 3));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

export function insertMathBlock(tex = ''): Command {
  return (state, dispatch) => insertBlock(N.math_block.create({ tex }), 'node')(state, dispatch);
}

export function insertMathInline(tex?: string): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    const text = tex ?? (empty ? '' : state.doc.textBetween(from, to, ' '));
    if (!dispatch) return true;
    const node = N.math_inline.create({ tex: text });
    const tr = state.tr.replaceSelectionWith(node);
    tr.setSelection(NodeSelection.create(tr.doc, from));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

export function insertImage(src: string, alt = ''): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const node = N.image.create({ src, alt: alt || null });
    dispatch(state.tr.replaceSelectionWith(node).scrollIntoView());
    return true;
  };
}

/** The whole link the cursor is in, if it's in one. */
export function linkAround($pos: ResolvedPos): { from: number; to: number; href: string } | null {
  const mark = M.link.isInSet($pos.marks());
  if (!mark || !$pos.parent.inlineContent) return null;
  const start = $pos.start();
  const offset = $pos.pos - start;
  const kids: Array<{ from: number; to: number; on: boolean }> = [];
  $pos.parent.forEach((n, off) => kids.push({ from: off, to: off + n.nodeSize, on: !!mark.isInSet(n.marks) }));
  let hit = kids.findIndex((k) => k.on && k.from < offset && offset <= k.to);
  if (hit < 0) hit = kids.findIndex((k) => k.on && k.from <= offset && offset <= k.to);
  if (hit < 0) return null;
  let a = hit;
  let b = hit;
  while (a > 0 && kids[a - 1].on) a--;
  while (b + 1 < kids.length && kids[b + 1].on) b++;
  return { from: start + kids[a].from, to: start + kids[b].to, href: String(mark.attrs.href) };
}

/**
 * Adds a link to the selected text, or inserts the text as a link. With the cursor in a link,
 * changes that link. An empty href removes the link.
 */
export function setLink(href: string, text?: string): Command {
  return (state, dispatch) => {
    let { from, to, empty } = state.selection;
    const around = empty ? linkAround(state.selection.$from) : null;
    if (around) {
      ({ from, to } = around);
      empty = false;
    }
    if (!dispatch) return true;
    let tr = state.tr;
    if (!href) {
      dispatch(tr.removeMark(from, to, M.link));
      return true;
    }
    const mark = M.link.create({ href });
    if (empty) {
      const label = text || href;
      tr = tr.insertText(label, from, to).addMark(from, from + label.length, mark);
    } else {
      if (text && text !== state.doc.textBetween(from, to)) tr = tr.insertText(text, from, to);
      const end = text ? from + text.length : to;
      tr = tr.removeMark(from, end, M.link).addMark(from, end, mark);
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}

export function insertWikiLink(title: string): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    dispatch(state.tr.replaceSelectionWith(N.wiki_link.create({ raw: title })).scrollIntoView());
    return true;
  };
}

/** Toggles the checkbox of the task the cursor is in. */
export const toggleTaskDone: Command = (state, dispatch) => {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type === N.list_item && n.attrs.checked !== null) {
      if (dispatch) dispatch(state.tr.setNodeMarkup($from.before(d), undefined, { ...n.attrs, checked: !n.attrs.checked }));
      return true;
    }
  }
  return false;
};

// ---------------------------------------------------------------- the toolbar

export const COMMANDS: Record<string, (args: Record<string, unknown>) => Command> = {
  bold: () => toggle(M.strong),
  italic: () => toggle(M.em),
  strike: () => toggle(M.strike),
  highlight: () => toggle(M.highlight),
  code: () => toggle(M.code),
  h1: () => lineScoped(setHeading(1), false),
  h2: () => lineScoped(setHeading(2), false),
  h3: () => lineScoped(setHeading(3), false),
  paragraph: () => setParagraph,
  bullet: () => lineScoped(toggleList('bullet')),
  ordered: () => lineScoped(toggleList('ordered')),
  task: () => lineScoped(toggleList('task')),
  toggleDone: () => toggleTaskDone,
  indent: () => indent,
  outdent: () => outdent,
  quote: () => lineScoped(toggleQuote, false),
  codeBlock: () => toggleCodeLines,
  rule: () => insertRule,
  table: (a) => insertTable(Number(a.rows) || 3, Number(a.cols) || 3),
  addRowAfter: () => addRowAfter,
  addRowBefore: () => addRowBefore,
  addColumnAfter: () => addColumnAfter,
  addColumnBefore: () => addColumnBefore,
  deleteRow: () => deleteRow,
  deleteColumn: () => deleteColumn,
  deleteTable: () => deleteTable,
  mathBlock: (a) => insertMathBlock(typeof a.tex === 'string' ? a.tex : ''),
  mathInline: (a) => insertMathInline(typeof a.tex === 'string' ? a.tex : undefined),
  link: (a) => setLink(String(a.href ?? ''), typeof a.text === 'string' ? a.text : undefined),
  image: (a) => insertImage(String(a.src ?? ''), String(a.alt ?? '')),
  wiki: (a) => insertWikiLink(String(a.title ?? '')),
  undo: () => undo,
  redo: () => redo,
};

export interface ToolbarState {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  highlight: boolean;
  code: boolean;
  link: string | null;
  block: 'paragraph' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'code' | 'math' | 'other';
  list: 'bullet' | 'ordered' | 'task' | null;
  quote: boolean;
  table: boolean;
  canIndent: boolean;
  canOutdent: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export function toolbarState(state: EditorState): ToolbarState {
  const { $from } = state.selection;
  const parent = $from.parent;
  let block: ToolbarState['block'] = 'other';
  if (state.selection instanceof NodeSelection && state.selection.node.type === N.math_block) block = 'math';
  else if (parent.type === N.paragraph) block = 'paragraph';
  else if (parent.type === N.heading) block = `h${parent.attrs.level}` as ToolbarState['block'];
  else if (parent.type === N.code_block) block = 'code';
  let quote = false;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === N.blockquote) quote = true;
  const l = inList(state);
  const linkMark = M.link.isInSet($from.marks());
  return {
    bold: markActive(state, M.strong),
    italic: markActive(state, M.em),
    strike: markActive(state, M.strike),
    highlight: markActive(state, M.highlight),
    code: markActive(state, M.code),
    link: linkMark ? String(linkMark.attrs.href) : null,
    block,
    list: l ? (l.task ? 'task' : l.type === N.ordered_list ? 'ordered' : 'bullet') : null,
    quote,
    table: isInTable(state),
    canIndent: sinkListItem(N.list_item)(state),
    canOutdent: liftListItem(N.list_item)(state),
    canUndo: undoDepth(state) > 0,
    canRedo: redoDepth(state) > 0,
  };
}
