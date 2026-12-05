import MarkdownIt, { type MarkdownIt as MarkdownItType, type StateCore, type Token } from 'markdown-it';
import { Fragment, type Mark, type Node as PMNode } from 'prosemirror-model';
import { MarkdownParser, MarkdownSerializer, MarkdownSerializerState } from 'prosemirror-markdown';
import { matchInlineMath } from '../../../shared/math';
import { highlightPlugin, mathPlugin, wikiLinkPlugin } from '../lib/mdplugins';
import { schema } from './schema';

/**
 * Markdown in and out of the rich editor.
 *
 * Notes are files, and people edit them in other apps too, so the editor must not rewrite
 * what it didn't change. Every top-level block remembers the exact text it came from; when
 * the note is written back, untouched blocks are copied verbatim and only edited blocks are
 * serialized. A note opened and closed (or edited in one paragraph) keeps the rest of its
 * Markdown byte for byte.
 */

// ---------------------------------------------------------------- tokenizer

/** `- [ ] task` items: mark the list item, drop the brackets from its text. */
function taskItems(md: MarkdownItType): void {
  md.core.ruler.after('inline', 'rich_tasks', (state: StateCore) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length; i++) {
      const inline = tokens[i];
      if (inline.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
      const m = /^\[([ xX])\](?=\s|$)/.exec(inline.content);
      if (!m) continue;
      const first = inline.children?.[0];
      if (!first || first.type !== 'text' || !first.content.startsWith(m[0])) continue;
      first.content = first.content.slice(m[0].length).replace(/^[ \t]/, '');
      tokens[i - 2].meta = { ...(tokens[i - 2].meta ?? {}), checked: m[1] !== ' ' };
    }
  });
}

/** [[wiki link]] tokens come as open/text/close; the editor wants one node. */
function wikiAtoms(md: MarkdownItType): void {
  md.core.ruler.after('inline', 'rich_wiki', (state: StateCore) => {
    for (const block of state.tokens) {
      const kids = block.children;
      if (!kids) continue;
      for (let i = 0; i < kids.length; i++) {
        if (kids[i].type !== 'wikilink_open') continue;
        const tok = new state.Token('wikilink', '', 0);
        tok.meta = { raw: (kids[i].meta as { raw?: string } | null)?.raw ?? '' };
        kids.splice(i, 3, tok);
      }
    }
  });
}

/**
 * The editor has one level of each mark: emphasis inside emphasis (`*a _b_ c*`) is just
 * emphasis. Nested copies are dropped so the outer one keeps going after the inner one ends.
 */
function flatMarks(md: MarkdownItType): void {
  md.core.ruler.after('inline', 'rich_flat_marks', (state: StateCore) => {
    for (const block of state.tokens) {
      const kids = block.children;
      if (!kids) continue;
      const depth = new Map<string, number>();
      const dups = new Map<string, boolean[]>();
      const keep: Token[] = [];
      for (const t of kids) {
        const m = /^(em|strong|s|mark|link)_(open|close)$/.exec(t.type);
        if (!m) {
          keep.push(t);
          continue;
        }
        const kind = m[1];
        const stack = dups.get(kind) ?? [];
        dups.set(kind, stack);
        const d = depth.get(kind) ?? 0;
        if (m[2] === 'open') {
          stack.push(d > 0);
          if (d > 0) continue;
          depth.set(kind, d + 1);
        } else {
          if (stack.pop()) continue;
          depth.set(kind, Math.max(0, d - 1));
        }
        keep.push(t);
      }
      block.children = keep;
    }
  });
}

/** `<br>` in a table cell (or anywhere) is a line break, not raw HTML. */
function brTags(md: MarkdownItType): void {
  md.core.ruler.after('inline', 'rich_br', (state: StateCore) => {
    for (const block of state.tokens) {
      for (const t of block.children ?? []) {
        if (t.type === 'html_inline' && /^<br\s*\/?>$/i.test(t.content)) {
          t.type = 'hardbreak';
          t.tag = 'br';
          t.content = '';
        }
      }
    }
  });
}

export const tokenizer = new MarkdownIt('commonmark', { html: true, linkify: true })
  .enable(['table', 'strikethrough', 'linkify'])
  .use(wikiLinkPlugin)
  .use(mathPlugin)
  .use(highlightPlugin)
  .use(taskItems)
  .use(wikiAtoms)
  .use(flatMarks)
  .use(brTags);

// ---------------------------------------------------------------- parser

/** markdown-it hides the paragraphs of a tight list: look at the list's first one. */
function listIsTight(tokens: Token[], i: number): boolean {
  const level = tokens[i].level + 2;
  for (let j = i + 1; j < tokens.length && tokens[j].level >= tokens[i].level + 1; j++) {
    if (tokens[j].type === 'paragraph_open' && tokens[j].level === level) return tokens[j].hidden;
  }
  return true;
}

function alignOf(tok: Token): string | null {
  const m = /text-align:\s*(left|right|center)/.exec(String(tok.attrGet('style') ?? ''));
  return m ? m[1] : null;
}

let feed: Token[] = [];
const parser = new MarkdownParser(schema, { parse: () => feed } as unknown as MarkdownItType, {
  blockquote: { block: 'blockquote' },
  paragraph: { block: 'paragraph' },
  list_item: { block: 'list_item', getAttrs: (tok) => ({ checked: (tok.meta as { checked?: boolean } | null)?.checked ?? null }) },
  bullet_list: { block: 'bullet_list', getAttrs: (tok, tokens, i) => ({ tight: listIsTight(tokens, i), bullet: tok.markup || '-' }) },
  ordered_list: {
    block: 'ordered_list',
    getAttrs: (tok, tokens, i) => ({ order: Number(tok.attrGet('start')) || 1, tight: listIsTight(tokens, i), delim: tok.markup === ')' ? ')' : '.' }),
  },
  heading: { block: 'heading', getAttrs: (tok) => ({ level: Number(tok.tag.slice(1)) }) },
  code_block: { block: 'code_block', noCloseToken: true },
  fence: { block: 'code_block', getAttrs: (tok) => ({ params: tok.info || '', fence: tok.markup || '```' }), noCloseToken: true },
  hr: { node: 'horizontal_rule', getAttrs: (tok) => ({ markup: tok.markup || '---' }) },
  image: { node: 'image', getAttrs: (tok) => ({ src: String(tok.attrGet('src') ?? ''), title: tok.attrGet('title') ? String(tok.attrGet('title')) : null, alt: altText(tok.children) || null }) },
  hardbreak: { node: 'hard_break', attrs: { markup: '\\\n' } },
  softbreak: { node: 'hard_break', attrs: { markup: '\n' } },
  em: { mark: 'em', getAttrs: (tok) => ({ markup: tok.markup || '*' }) },
  strong: { mark: 'strong', getAttrs: (tok) => ({ markup: tok.markup || '**' }) },
  s: { mark: 'strike' },
  mark: { mark: 'highlight' },
  link: {
    mark: 'link',
    getAttrs: (tok) => ({
      href: String(tok.attrGet('href') ?? ''),
      title: tok.attrGet('title') ? String(tok.attrGet('title')) : null,
      auto: tok.markup === 'linkify' ? 'linkify' : tok.markup === 'autolink' ? 'autolink' : false,
    }),
  },
  code_inline: { mark: 'code', noCloseToken: true },
  math_block: { node: 'math_block', getAttrs: (tok) => ({ tex: tok.content }), noCloseToken: true },
  math_inline: { node: 'math_inline', getAttrs: (tok) => ({ tex: tok.content, display: false }), noCloseToken: true },
  math_inline_display: { node: 'math_inline', getAttrs: (tok) => ({ tex: tok.content, display: true }), noCloseToken: true },
  wikilink: { node: 'wiki_link', getAttrs: (tok) => ({ raw: (tok.meta as { raw?: string } | null)?.raw ?? '' }), noCloseToken: true },
  html_block: { node: 'html_block', getAttrs: (tok) => ({ raw: tok.content.replace(/\n+$/, '') }), noCloseToken: true },
  html_inline: { node: 'html_inline', getAttrs: (tok) => ({ raw: tok.content }), noCloseToken: true },
  table: { block: 'table' },
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: 'table_row' },
  th: { block: 'table_header', getAttrs: (tok) => ({ align: alignOf(tok) }) },
  td: { block: 'table_cell', getAttrs: (tok) => ({ align: alignOf(tok) }) },
});

function parseTokens(tokens: Token[]): PMNode[] {
  feed = tokens;
  try {
    const doc = parser.parse('');
    const out: PMNode[] = [];
    doc.forEach((n) => out.push(n));
    return out;
  } finally {
    feed = [];
  }
}

// ---------------------------------------------------------------- the source-keeping model

/**
 * Where a top-level block came from: its exact text, the text after it, and its position.
 * A dirty block was edited: it's written fresh, but keeps its place and the spacing around
 * it. `origin` is the block as it was read, so undoing back to it restores the exact text.
 */
export interface BlockInfo {
  src: string;
  gap: string;
  index: number;
  dirty?: boolean;
  origin?: PMNode;
}

export interface Model {
  doc: PMNode;
  info: WeakMap<PMNode, BlockInfo>;
  /** Text before the first block (blank lines, usually nothing). */
  lead: string;
}

const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?=\r?\n|$)/;

/** A picture's description as text, the way a browser gets it from `![…]`: markup gone, escapes undone. */
function altText(tokens: Token[] | null): string {
  let out = '';
  for (const t of tokens ?? []) {
    if (t.type === 'text' || t.type === 'text_special' || t.type === 'code_inline' || t.type === 'html_inline') out += t.content;
    else if (t.type === 'softbreak' || t.type === 'hardbreak') out += ' ';
    else if (t.type === 'image') out += altText(t.children);
    else if (t.type === 'math_inline') out += `$${t.content}$`;
    else if (t.type === 'math_inline_display') out += `$$${t.content}$$`;
  }
  return out;
}

/** YAML front matter at the very top: "---", some "key: value" lines, "---". */
function frontMatter(text: string): RegExpExecArray | null {
  const m = FRONT_MATTER.exec(text);
  return m && /^[\w-]+[ \t]*:/m.test(m[1]) ? m : null;
}

/** Parses a note. Each top-level node in the result knows its original text. */
export function parseDocument(text: string): Model {
  const info = new WeakMap<PMNode, BlockInfo>();
  const nodes: PMNode[] = [];
  const srcs: Array<{ src: string; gap: string }> = [];

  let bodyStart = 0;
  const fm = frontMatter(text);
  if (fm) {
    nodes.push(schema.nodes.front_matter.create({ raw: fm[0] }));
    srcs.push({ src: fm[0], gap: '' });
    bodyStart = fm[0].length;
  }
  const body = text.slice(bodyStart);
  const lines = body.split('\n');
  const starts: number[] = [];
  let off = 0;
  for (const l of lines) {
    starts.push(off);
    off += l.length + 1;
  }
  const lineEnd = (k: number) => starts[k] + lines[k].length;

  let tokens: Token[] = [];
  try {
    tokens = tokenizer.parse(body, {});
  } catch {
    tokens = [];
  }

  const groups: Array<{ start: number; end: number; tokens: Token[] }> = [];
  for (let i = 0; i < tokens.length; ) {
    const t = tokens[i];
    let j = i;
    if (t.nesting === 1) {
      let depth = 0;
      for (; j < tokens.length; j++) {
        depth += tokens[j].nesting;
        if (depth === 0) break;
      }
    }
    if (t.map) {
      let [start, end] = t.map;
      while (end - 1 > start && lines[end - 1].trim() === '') end--;
      groups.push({ start, end, tokens: tokens.slice(i, j + 1) });
    }
    i = j + 1;
  }

  let lead = '';
  if (!groups.length) {
    if (fm) srcs[0].gap = body;
    else lead = body;
  } else {
    const first = starts[groups[0].start];
    if (fm) srcs[0].gap = body.slice(0, first);
    else lead = body.slice(0, first);
  }

  groups.forEach((g, gi) => {
    const from = starts[g.start];
    const to = lineEnd(g.end - 1);
    const next = gi + 1 < groups.length ? starts[groups[gi + 1].start] : body.length;
    const src = body.slice(from, to);
    const gap = body.slice(to, next);
    let parsed: PMNode[] = [];
    try {
      parsed = parseTokens(g.tokens);
    } catch {
      parsed = [];
    }
    const node = parsed.length === 1 ? parsed[0] : schema.nodes.html_block.create({ raw: src });
    nodes.push(node);
    srcs.push({ src, gap });
  });

  if (!nodes.length) nodes.push(schema.nodes.paragraph.create());
  const doc = schema.nodes.doc.create(null, nodes);
  doc.forEach((n, _o, i) => {
    if (srcs[i]) info.set(n, { src: srcs[i].src, gap: srcs[i].gap, index: i });
  });
  return { doc, info, lead };
}

/** Writes the note back: original text for untouched blocks, fresh Markdown for the rest. */
export function serializeDocument(model: { doc: PMNode; info: WeakMap<PMNode, BlockInfo>; lead: string }): string {
  return serializeWithRanges(model).text;
}

/** Like serializeDocument, also saying where each top-level block landed in the text. */
export function serializeWithRanges(model: { doc: PMNode; info: WeakMap<PMNode, BlockInfo>; lead: string }): {
  text: string;
  ranges: Array<[number, number]>;
} {
  const { doc, info } = model;
  const ranges: Array<[number, number]> = [];
  let out = '';
  let prev: { node: PMNode; inf: BlockInfo | undefined; text: string; range: number } | null = null;
  doc.forEach((node) => {
    const inf = info.get(node);
    let text = inf && !inf.dirty ? inf.src : serializeChecked(node);
    if (!text) {
      // An empty paragraph has no Markdown. It lives in the editor until it gets some text.
      ranges.push([out.length, out.length]);
      return;
    }
    if (!prev) {
      if (inf && inf.index === 0) out += model.lead;
      // A note can't start with "---" unless that's front matter.
      if (text === '---' && node.type === schema.nodes.horizontal_rule && (!inf || inf.dirty)) text = '***';
    } else {
      let sep = separator(prev, { node, inf, text });
      // A code block written as it was may not end where it used to: one whose fence was never
      // closed ran to the end of the note, and now something comes after it. Then it's written
      // afresh, which closes it.
      const neighbours = prev.inf && inf && inf.index === prev.inf.index + 1;
      if (!neighbours && prev.inf && !prev.inf.dirty && prev.node.type === schema.nodes.code_block && !separates(prev.text, sep, text)) {
        const fresh = serializeChecked(prev.node);
        const at = ranges[prev.range][0];
        out = out.slice(0, at) + fresh;
        ranges[prev.range] = [at, at + fresh.length];
        // Empty paragraphs after it sit at its end.
        for (let k = prev.range + 1; k < ranges.length; k++) ranges[k] = [out.length, out.length];
        prev = { ...prev, inf: { ...prev.inf, dirty: true }, text: fresh };
        sep = separator(prev, { node, inf, text });
      }
      out += sep;
    }
    ranges.push([out.length, out.length + text.length]);
    out += text;
    prev = { node, inf, text, range: ranges.length - 1 };
  });
  // Nor can it start with a rule that an edit further down has turned into front matter (a
  // "key: value" line, then a new "---"): then the rule is written the other way.
  if (doc.firstChild?.type !== schema.nodes.front_matter && out.startsWith('---') && frontMatter(out)) out = `***${out.slice(3)}`;
  const last = prev as { inf: BlockInfo | undefined } | null;
  if (last) out += last.inf ? last.inf.gap : '\n';
  // Only blank lines: they stay as they were.
  else if (!/\S/.test(model.lead)) out = model.lead;
  return { text: out, ranges };
}

const BLANK_LINE = /\n[ \t]*\r?\n/;

/** What goes between two blocks: the original spacing when they were neighbours, else a blank line. */
function separator(a: { node: PMNode; inf: BlockInfo | undefined; text: string }, b: { node: PMNode; inf: BlockInfo | undefined; text: string }): string {
  if (a.inf && b.inf && b.inf.index === a.inf.index + 1) {
    const gap = a.inf.gap;
    if (!(a.inf.dirty || b.inf.dirty) || a.node.type === schema.nodes.front_matter || BLANK_LINE.test(gap)) return gap;
    // "# Title\nText" is fine, but not once the title is turned into text.
    if (separates(a.text, gap, b.text)) return gap;
  }
  if (a.inf && /\S/.test(a.inf.gap)) return `\n\n${a.inf.gap.replace(/^\s*\n/, '').replace(/\n*$/, '')}\n\n`;
  return '\n\n';
}

/** Whether two blocks with this text between them still read as two blocks. */
function separates(a: string, gap: string, b: string): boolean {
  const head = a + gap;
  const line = head.split('\n').length - 1;
  let tokens: Token[];
  try {
    tokens = tokenizer.parse(head + b, {});
  } catch {
    return false;
  }
  const starts = tokens.filter((t) => t.level === 0 && t.nesting !== -1 && t.map).map((t) => t.map![0]);
  return starts.length === 2 && starts[1] === line;
}

// ---------------------------------------------------------------- fresh Markdown, checked

const written = new WeakMap<PMNode, string>();

/**
 * Markdown for an edited block, checked by reading it back. Escaping is kept to a minimum so
 * the file stays readable; in the rare case that isn't enough, everything that could be
 * Markdown is escaped.
 */
export function serializeChecked(node: PMNode): string {
  const hit = written.get(node);
  if (hit !== undefined) return hit;
  if (isBlank(node)) {
    written.set(node, '');
    return '';
  }
  let text = serializeBlock(node);
  if (text && !readsBack(node, text)) {
    const safe = serializeBlock(node, true);
    // Neither may read back exactly when a space had to be added (Markdown can't close
    // emphasis between punctuation and a letter: "*a.*b" is written "*a.* b"); then take the
    // one that reads back apart from that.
    if (readsBack(node, safe) || (!readsBack(node, text, true) && readsBack(node, safe, true))) text = safe;
  }
  written.set(node, text);
  return text;
}

function readsBack(node: PMNode, text: string, noSpaces = false): boolean {
  if (node.type === schema.nodes.front_matter || node.type === schema.nodes.html_block) return true;
  let nodes: PMNode[];
  try {
    nodes = parseTokens(tokenizer.parse(text, {}));
  } catch {
    return false;
  }
  const want = canonical(node, noSpaces);
  const got = nodes.map((n) => canonical(n, noSpaces)).filter(Boolean);
  return got.length === (want ? 1 : 0) && (!want || got[0] === want);
}

/** A block with nothing to write: an empty paragraph (or one of only spaces), an empty formula. */
export function isBlank(node: PMNode): boolean {
  if (node.type === schema.nodes.paragraph) return canonical(node) === '';
  if (node.type === schema.nodes.math_block) return !String(node.attrs.tex ?? '').trim();
  return false;
}

// ---------------------------------------------------------------- what a document looks like

const EXPELLED = new Set(['em', 'strong', 'strike', 'highlight']);
const HSPACE = /[ \t]/;

function markKey(m: { type: { name: string }; attrs: Record<string, unknown> }): string {
  return m.type.name === 'link' ? `link<${String(m.attrs.href)}|${String(m.attrs.title ?? '')}>` : m.type.name;
}

type InlineItem = { ch: string; marks: string; atom?: boolean };

function inlineOf(node: PMNode, noSpaces = false): string {
  const lines: InlineItem[][] = [[]];
  node.forEach((child) => {
    if (child.type === schema.nodes.hard_break) {
      lines.push([]);
      return;
    }
    const line = lines[lines.length - 1];
    if (child.type === schema.nodes.math_inline && !String(child.attrs.tex ?? '').trim()) return; // still being written
    if (child.isText) {
      for (const ch of child.text ?? '') {
        const ws = /\s/.test(ch);
        if (ws && noSpaces) continue;
        line.push({ ch, marks: child.marks.filter((m) => !(ws && EXPELLED.has(m.type.name))).map(markKey).sort().join(',') });
      }
      return;
    }
    const a = child.attrs;
    const v =
      child.type === schema.nodes.math_inline
        ? `math:${a.display ? 'D' : 'i'}:${normalTex(String(a.tex ?? ''))}`
        : child.type === schema.nodes.image
          ? `img:${String(a.src)}|${String(a.alt ?? '').replace(/\s+/g, ' ').trim()}|${String(a.title ?? '')}`
          : `${child.type.name}:${String(a.raw ?? '')}`;
    line.push({ ch: v, marks: child.marks.filter((m) => m.type !== schema.marks.code).map(markKey).sort().join(','), atom: true });
  });
  // Markdown drops spaces at the start and end of lines, and line breaks at the end.
  const loose = (it: InlineItem) => !it.atom && HSPACE.test(it.ch) && !it.marks.split(',').includes('code');
  for (const l of lines) {
    while (l.length && loose(l[0])) l.shift();
    while (l.length && loose(l[l.length - 1])) l.pop();
  }
  while (lines.length > 1 && !lines[lines.length - 1].length) lines.pop();
  return lines
    .map((l) => {
      let s = '';
      let marks: string | null = null;
      for (const it of l) {
        if (it.marks !== marks) {
          s += `{${it.marks}}`;
          marks = it.marks;
        }
        s += it.atom ? `⟦${it.ch}⟧` : it.ch;
      }
      return s;
    })
    .join('⏎');
}

/**
 * A block as it looks, ignoring what Markdown can't keep (empty paragraphs, spaces at the ends
 * of lines, which bullet character a list uses). Two blocks with the same canonical form look
 * the same.
 */
export function canonical(node: PMNode, noSpaces = false): string {
  const N = schema.nodes;
  const inlineCanonical = (n: PMNode) => inlineOf(n, noSpaces);
  const kids = () => {
    const out: string[] = [];
    node.forEach((c) => {
      const s = canonical(c, noSpaces);
      if (s) out.push(s);
    });
    return out.join(',');
  };
  switch (node.type) {
    case N.paragraph: {
      const s = inlineCanonical(node);
      return s ? `p(${s})` : '';
    }
    case N.heading:
      return `h${node.attrs.level}(${inlineCanonical(node)})`;
    case N.code_block:
      return `code<${String(node.attrs.params ?? '').trim()}>(${node.textContent.replace(/\n+$/, '')})`;
    case N.blockquote:
      return `quote(${kids()})`;
    case N.bullet_list:
      return `ul(${kids()})`;
    case N.ordered_list:
      return `ol<${node.attrs.order}>(${kids()})`;
    case N.list_item:
      return `li<${node.attrs.checked}>(${kids()})`;
    case N.horizontal_rule:
      return 'hr';
    case N.math_block:
      return String(node.attrs.tex ?? '').trim() ? `math(${normalTex(String(node.attrs.tex))})` : '';
    case N.table: {
      const rows: string[] = [];
      node.forEach((row, _o, r) => {
        const cells: string[] = [];
        row.forEach((cell) => cells.push(`${r === 0 ? `<${cell.attrs.align ?? ''}>` : ''}${inlineCanonical(cell)}`));
        rows.push(cells.join('|'));
      });
      return `table(${rows.join('/')})`;
    }
    case N.front_matter:
      return `fm(${String(node.attrs.raw)})`;
    case N.html_block:
      return `html(${String(node.attrs.raw).replace(/\s+$/, '')})`;
    default:
      return node.isTextblock ? `${node.type.name}(${inlineCanonical(node)})` : `${node.type.name}(${kids()})`;
  }
}

// ---------------------------------------------------------------- serializer

const ASCII_PUNCT = /[!-/:-@[-`{-~]/;

let safeMode = false;

/** Escapes plain text so it stays plain text, touching as little as possible. */
/**
 * Escapes what in `s` would turn into Markdown. `after` is the text that follows it in the same
 * paragraph (in other formatting), for what can pair up across it: "==" and "$".
 */
export function escapeText(s: string, lineStart: boolean, inTable = false, after = '', label = false): string {
  if (safeMode) {
    // Everything that could be Markdown, including the dots that would make an address a link.
    const out = s.replace(/[!-/:-@[-`{-~]/g, (c) => (`,'";?`.includes(c) ? c : `\\${c}`));
    return lineStart ? out.replace(/^[ \t]+/, '') : out;
  }
  let out = '';
  // Brackets only matter when they could make a link: [text](…), [text][…], [[note]].
  const linky = label || /\]\(|\]\[|\[\[|\]\]|\]:/.test(s);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    switch (c) {
      case '\\':
        out += i + 1 >= s.length || ASCII_PUNCT.test(s[i + 1]) ? '\\\\' : '\\';
        break;
      case '*': {
        // "5 * 3" can't be emphasis; "*a*" and "a*b*" can.
        const spaced = (i === 0 || /\s/.test(s[i - 1])) && (i + 1 >= s.length || /\s/.test(s[i + 1]));
        out += spaced && !(lineStart && i === 0) ? '*' : '\\*';
        break;
      }
      case '`':
        out += `\\${c}`;
        break;
      case '[':
      case ']':
        out += linky ? `\\${c}` : c;
        break;
      case '_': {
        const word = /[\p{L}\p{N}]/u;
        out += i > 0 && i + 1 < s.length && word.test(s[i - 1]) && word.test(s[i + 1]) ? '_' : '\\_';
        break;
      }
      case '~':
        out += s[i + 1] === '~' || s[i - 1] === '~' ? '\\~' : '~';
        break;
      case '=': {
        // At the end of this text, formatting follows, which can start a highlight.
        const next = i + 2 < s.length ? s[i + 2] : after ? '*' : undefined;
        const opens = s[i + 1] === '=' && next !== undefined && next !== ' ' && next !== '=' && (s.indexOf('==', i + 3) > 0 || after.includes('=='));
        out += opens ? '\\=' : '=';
        break;
      }
      case '$':
        out += matchInlineMath(s, i) || (after && matchInlineMath(s + after, i)) ? '\\$' : '$';
        break;
      case '<':
        out += /[A-Za-z/!?]/.test(s[i + 1] ?? '') ? '\\<' : '<';
        break;
      case '&':
        out += /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/.test(s.slice(i, i + 40)) ? '\\&' : '&';
        break;
      case '|':
        out += inTable ? '\\|' : '|';
        break;
      default:
        out += c;
    }
  }
  if (lineStart) {
    out = out
      // Spaces at the start of a line mean nothing in Markdown, or worse (code, list continuation).
      .replace(/^[ \t]+/, '')
      .replace(/^(#{1,6})(?=[ \t]|$)/, '\\$1')
      .replace(/^([-+*])(?=[ \t]|$)/, '\\$1')
      // "[ ] text" or "[x] text" at the start of a list item would make it a task.
      .replace(/^\[([ xX])\](?=[ \t]|$)/, '\\[$1]')
      .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, '$1\\$2')
      .replace(/^>/, '\\>')
      .replace(/^(=+|-+)([ \t]*)$/, '\\$1$2')
      .replace(/^\$\$/, '\\$$$$')
      // A line like "--- | ---" under "a | b" would make a table.
      .replace(/^([|:-])(?=[ \t|:-]*$)(?=.*-)/, '\\$1');
  }
  return out;
}

interface InlineContext {
  text: string;
  start: boolean;
  markup: Array<{ from: number; to: number }>;
}

/** Whether text written now starts a line (emphasis markers before it don't count). */
function atLineStart(state: MarkdownSerializerState): boolean {
  const ctx = (state as unknown as { inlineContext: InlineContext | null }).inlineContext;
  if (!ctx) return (state as unknown as { startOfLine: boolean }).startOfLine;
  const nl = ctx.text.lastIndexOf('\n');
  let i = nl + 1;
  let rest = '';
  for (const m of ctx.markup) {
    if (m.to <= i) continue;
    if (m.from > i) rest += ctx.text.slice(i, m.from);
    i = Math.max(i, m.to);
  }
  rest += ctx.text.slice(i);
  return rest === '' && (nl >= 0 || ctx.start);
}

let inTableCell = false;

function longestRun(text: string, ch: string): number {
  let best = 0;
  let run = 0;
  for (const c of text) {
    run = c === ch ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}

export const serializer: MarkdownSerializer = new MarkdownSerializer(
  {
    blockquote(state, node) {
      state.wrapBlock('> ', null, node, () => state.renderContent(node));
    },
    code_block(state, node) {
      // A language name with a backtick in it only works after a ~~~ fence.
      const params = String(node.attrs.params ?? '').replace(/\n/g, ' ');
      const fenceChar = String(node.attrs.fence ?? '```')[0] === '~' || params.includes('`') ? '~' : '`';
      const len = Math.max(3, String(node.attrs.fence ?? '').length, longestRun(node.textContent, fenceChar) + 1);
      const fence = fenceChar.repeat(len);
      state.write(`${fence}${params}\n`);
      state.text(node.textContent, false);
      state.ensureNewLine();
      state.write(fence);
      state.closeBlock(node);
    },
    heading(state, node) {
      let lines = false;
      node.forEach((c) => {
        lines ||= c.type === schema.nodes.hard_break;
      });
      if (lines && node.attrs.level <= 2) {
        // A heading over several lines only exists underlined ("Title\n===").
        state.renderInline(node);
        state.ensureNewLine();
        state.write(node.attrs.level === 1 ? '===' : '---');
      } else {
        state.write(`${'#'.repeat(node.attrs.level)} `);
        state.renderInline(node, false);
      }
      state.closeBlock(node);
    },
    horizontal_rule(state, node) {
      state.write(node.attrs.markup || '---');
      state.closeBlock(node);
    },
    bullet_list(state, node) {
      blankLineIfNeeded(state, node);
      state.renderList(node, '  ', () => `${node.attrs.bullet || '-'} `);
    },
    ordered_list(state, node) {
      blankLineIfNeeded(state, node);
      const start: number = node.attrs.order ?? 1;
      const delim: string = node.attrs.delim === ')' ? ')' : '.';
      const maxW = String(start + node.childCount - 1).length;
      state.renderList(node, ' '.repeat(maxW + 2), (i) => {
        const n = String(start + i);
        return `${n}${delim}${' '.repeat(maxW - n.length + 1)}`;
      });
    },
    list_item(state, node) {
      if (node.childCount > 1 && isBlank(node.firstChild!)) {
        // An item that starts with, say, a list: "- 2. a". Its first line has no text of its own;
        // a checkbox goes on a line of its own ("- [ ]", then the list under it).
        if (node.attrs.checked !== null) {
          state.write(node.attrs.checked ? '[x]' : '[ ]');
          state.closeBlock(node.firstChild!);
        }
        node.forEach((child, _o, i) => {
          if (i > 0) state.render(child, node, i);
        });
        return;
      }
      if (node.attrs.checked !== null) state.write(node.attrs.checked ? '[x] ' : '[ ] ');
      state.renderContent(node);
    },
    paragraph(state, node) {
      // An empty paragraph has no Markdown (it would only break the quote or list it's in).
      if (isBlank(node)) return;
      state.renderInline(node);
      state.closeBlock(node);
    },
    math_block(state, node) {
      const tex = normalTex(String(node.attrs.tex ?? ''));
      // An empty formula is still being written; it has no Markdown yet.
      if (tex.includes('\n')) state.text(`$$\n${tex}\n$$`, false);
      else if (tex) state.write(`$$ ${tex} $$`);
      state.closeBlock(node);
    },
    table(state, node) {
      const rows: string[][] = [];
      const aligns: Array<string | null> = [];
      node.forEach((row, _o, r) => {
        const cells: string[] = [];
        row.forEach((cell) => {
          cells.push(serializeCell(cell));
          if (r === 0) aligns.push(cell.attrs.align ?? null);
        });
        rows.push(cells);
      });
      const cols = Math.max(1, ...rows.map((r) => r.length));
      const line = (cells: string[]) => `| ${Array.from({ length: cols }, (_v, i) => cells[i] ?? '').join(' | ')} |`;
      const sep = `| ${Array.from({ length: cols }, (_v, i) => {
        const a = aligns[i];
        return a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---';
      }).join(' | ')} |`;
      const out = [line(rows[0] ?? []), sep, ...rows.slice(1).map(line)];
      state.text(out.join('\n'), false);
      state.closeBlock(node);
    },
    table_row() {},
    table_cell() {},
    table_header() {},
    front_matter(state, node) {
      state.text(String(node.attrs.raw ?? ''), false);
      state.closeBlock(node);
    },
    html_block(state, node) {
      state.text(String(node.attrs.raw ?? ''), false);
      state.closeBlock(node);
    },
    image(state, node) {
      const src = String(node.attrs.src ?? '');
      const dest = /[\s()<>]/.test(src) ? `<${src.replace(/[<>]/g, (c) => encodeURIComponent(c))}>` : src;
      const title = node.attrs.title ? ` "${String(node.attrs.title).replace(/"/g, '\\"')}"` : '';
      // text(), not write(): inside a line, write() would indent a second time in lists.
      // The description is read back as text, so brackets and anything else that would be markup are escaped.
      state.text(`![${escapeText(String(node.attrs.alt ?? '').replace(/\s*\n\s*/g, ' '), false, false, '', true)}](${dest}${title})`, false);
    },
    hard_break(state, node, parent, index) {
      // A break with nothing after it shows nothing, so Markdown can't keep it.
      let more = false;
      for (let i = index + 1; i < parent.childCount && !more; i++) more = !blankInline(parent.child(i));
      if (!more) return;
      if (inTableCell) {
        state.text('<br>', false);
        return;
      }
      // After an empty line a plain newline would end the paragraph: use a backslash break.
      let blank = true;
      for (let i = index - 1; i >= 0 && blank; i--) {
        const c = parent.child(i);
        if (c.type === node.type) break;
        blank = blankInline(c);
      }
      state.text(blank ? '\\\n' : String(node.attrs.markup ?? '\n'), false);
    },
    math_inline(state, node) {
      // A lone backslash at the end would escape the closing $; it means nothing in TeX anyway.
      const tex = normalTex(String(node.attrs.tex ?? ''));
      if (!tex) return;
      const d = node.attrs.display ? '$$' : '$';
      state.text(`${d}${tex}${d}`, false);
    },
    wiki_link(state, node) {
      state.text(`[[${String(node.attrs.raw ?? '')}]]`, false);
    },
    html_inline(state, node) {
      state.text(String(node.attrs.raw ?? ''), false);
    },
    text(state, node, parent, index) {
      const inAuto = (state as unknown as { inAutolink?: boolean }).inAutolink;
      if (inAuto) {
        state.text(node.text ?? '', false);
        return;
      }
      let after = '';
      for (let j = index + 1; j < parent.childCount; j++) {
        const n = parent.child(j);
        if (n.isText) after += n.text ?? '';
        else if (n.type === schema.nodes.hard_break) after += '\n';
      }
      let out = escapeText(node.text ?? '', atLineStart(state), inTableCell, after);
      // "$x$2" isn't math (TeX money rule), so a digit right after a formula is written as an entity.
      const before = index > 0 ? parent.child(index - 1) : null;
      if (before?.type === schema.nodes.math_inline && !before.attrs.display && /^\d/.test(out)) out = `&#${out.charCodeAt(0)};${out.slice(1)}`;
      state.text(out, false);
    },
  },
  {
    em: {
      open: (state, mark, parent, index) => emphasis(state, mark, parent, index, '*', '_'),
      close: (_s, mark, parent, index) => delimiters.get(mark) ?? (underscores(mark, parent, index, false) ? '_' : '*'),
      mixable: true,
      expelEnclosingWhitespace: true,
    },
    strong: {
      open: (state, mark, parent, index) => emphasis(state, mark, parent, index, '**', '__'),
      close: (_s, mark, parent, index) => delimiters.get(mark) ?? (underscores(mark, parent, index, false) ? '__' : '**'),
      mixable: true,
      expelEnclosingWhitespace: true,
    },
    strike: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
    highlight: { open: '==', close: '==', mixable: true, expelEnclosingWhitespace: true },
    link: {
      open(state, mark, parent, index) {
        const auto = linkStyle(mark, parent, index);
        (state as unknown as { inAutolink?: boolean }).inAutolink = auto !== null;
        return auto === 'autolink' ? '<' : auto === 'linkify' ? '' : '[';
      },
      close(state, mark, parent, index) {
        const s = state as unknown as { inAutolink?: boolean };
        const wasAuto = s.inAutolink;
        s.inAutolink = undefined;
        if (wasAuto) return linkStyle(mark, parent, index - 1) === 'autolink' ? '>' : '';
        const href = String(mark.attrs.href ?? '');
        const dest = /[\s<>]/.test(href) ? `<${href.replace(/[<>]/g, (c) => encodeURIComponent(c))}>` : href.replace(/[()]/g, '\\$&');
        const title = mark.attrs.title ? ` "${String(mark.attrs.title).replace(/"/g, '\\"')}"` : '';
        return `](${dest}${title})`;
      },
      mixable: true,
    },
    code: {
      open(_state, _mark, parent, index) {
        return backticksFor(parent, index, -1);
      },
      close(_state, _mark, parent, index) {
        return backticksFor(parent, index - 1, 1);
      },
      escape: false,
    },
  },
  { strict: false },
);

const WORD = /[\p{L}\p{N}]/u;

/**
 * Whether emphasis keeps its _underscores_: only when it was written that way and isn't inside
 * a word, where underscores don't work ("_a_b" is not emphasis, "*a*b" is).
 */
function underscores(mark: Mark, parent: PMNode, index: number, opening: boolean, any = false): boolean {
  if (!any && mark.attrs.markup !== '_' && mark.attrs.markup !== '__') return false;
  let start = opening ? index : index - 1;
  let end = start;
  while (start > 0 && mark.isInSet(parent.child(start - 1).marks)) start--;
  while (end + 1 < parent.childCount && mark.isInSet(parent.child(end + 1).marks)) end++;
  const before = start > 0 ? parent.child(start - 1) : null;
  const after = end + 1 < parent.childCount ? parent.child(end + 1) : null;
  const first = parent.child(start);
  const last = parent.child(end);
  const edge = (n: PMNode | null, atEnd: boolean) => (n?.isText ? (atEnd ? (n.text ?? '').slice(-1) : (n.text ?? '').charAt(0)) : '');
  return !WORD.test(edge(before, true)) && !WORD.test(edge(after, false)) && !/^\s|\s$/.test(edge(first, false) + edge(last, true));
}

/** The delimiter each run of emphasis was opened with, so it's closed with the same one. */
const delimiters = new WeakMap<Mark, string>();

/**
 * Opens emphasis: with underscores when it was written that way and they work there, and also
 * right after a star, where another star would run into it ("*a***b*" for italic "a" next to
 * italic "b" inside bold reads differently; "*a**_b_" doesn't).
 */
function emphasis(state: MarkdownSerializerState, mark: Mark, parent: PMNode, index: number, star: string, under: string): string {
  const st = state as unknown as { inlineContext?: { text: string } | null; out: string };
  const afterStar = (st.inlineContext ? st.inlineContext.text : st.out).endsWith('*');
  const d = underscores(mark, parent, index, true) || (afterStar && underscores(mark, parent, index, true, true)) ? under : star;
  delimiters.set(mark, d);
  return d;
}

/** A bare URL or <autolink> stays that way when its text is still the address. */
function linkStyle(mark: { attrs: Record<string, unknown> }, parent: PMNode, index: number): 'autolink' | 'linkify' | null {
  const auto = mark.attrs.auto;
  if (!auto) return null;
  const node = parent.maybeChild(index);
  if (!node || !node.isText) return null;
  // The link must be exactly this text: the next node must not carry the same link.
  const after = parent.maybeChild(index + 1);
  if (after && (mark as unknown as { isInSet: (m: readonly unknown[]) => unknown }).isInSet(after.marks)) return null;
  const href = String(mark.attrs.href ?? '');
  const text = node.text ?? '';
  const angle = /^[a-z][a-z0-9+.-]{1,31}:[^\s<>]*$/i.test(text) && (text === href || `mailto:${text}` === href);
  // <address> can't hold formatting: "<**https://x**>" isn't a link. (Other marks open inside a link.)
  const alone = node.marks.length === 1;
  if (auto === 'autolink') return angle && alone ? 'autolink' : null;
  if (!(href === text || href === `http://${text}` || href === `https://${text}` || href === `mailto:${text}`)) return null;
  // A bare address only stays one when nothing sticks to it: "https://a.b~~c~~" would read as
  // one long address, and so would the closing marks of formatting around it.
  const before = parent.maybeChild(index - 1);
  const prevChar = before ? (before.isText ? (before.text ?? '').slice(-1) : before.type === schema.nodes.hard_break ? ' ' : 'x') : ' ';
  const nextChar = after ? (after.isText ? (after.text ?? '').charAt(0) : after.type === schema.nodes.hard_break ? ' ' : 'x') : ' ';
  // Nor right after something that gets a backslash: markdown-it doesn't link an address that
  // follows an escape ("\*https://a.b" stays text). Only characters that are never escaped.
  if (node.marks.length === 1 && /\s/.test(nextChar) && /^[\s()"'{},;:?!.+-]$/.test(prevChar) && !(before && !before.isText && before.type !== schema.nodes.hard_break)) {
    if (!before?.isText || !(before.marks.length && /\S/.test(prevChar))) return 'linkify';
  }
  return angle && alone ? 'autolink' : null;
}

/** The text of the whole code span a node is part of (it can be split by other marks). */
function codeSpanText(parent: PMNode, index: number): string {
  const code = schema.marks.code;
  let from = index;
  let to = index;
  while (from > 0 && code.isInSet(parent.child(from - 1).marks)) from--;
  while (to + 1 < parent.childCount && code.isInSet(parent.child(to + 1).marks)) to++;
  let text = '';
  for (let i = from; i <= to; i++) text += parent.child(i).text ?? '';
  return text;
}

function backticksFor(parent: PMNode, index: number, side: number): string {
  const text = codeSpanText(parent, index);
  const ticks = '`'.repeat(longestRun(text, '`') + 1);
  // Markdown trims one space from each end of `code` when both ends have one, so pad then.
  const pad = text.includes('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '');
  if (!pad) return ticks;
  return side < 0 ? `${ticks} ` : ` ${ticks}`;
}

/**
 * A formula as it's written to Markdown: every $ escaped (so it can't end early), and no lone
 * backslash at the end (it would escape the closing $; it means nothing in TeX anyway).
 */
export function normalTex(tex: string): string {
  return escapeDollars(tex.trim())
    .replace(/(^|[^\\])((?:\\\\)*)\\$/, '$1$2')
    .trim();
}

/** Every $ in a formula escaped, so the formula can't end early. */
function escapeDollars(tex: string): string {
  let out = '';
  let slashes = 0;
  for (const c of tex) {
    if (c === '$' && slashes % 2 === 0) out += '\\';
    out += c;
    slashes = c === '\\' ? slashes + 1 : 0;
  }
  return out;
}

function serializeCell(cell: PMNode): string {
  const prev = inTableCell;
  inTableCell = true;
  try {
    const State = MarkdownSerializerState as unknown as new (
      nodes: MarkdownSerializer['nodes'],
      marks: MarkdownSerializer['marks'],
      options: Record<string, unknown>,
    ) => MarkdownSerializerState;
    const state = new State(serializer.nodes, serializer.marks, { strict: false });
    state.renderInline(cell);
    return (state as unknown as { out: string }).out.replace(/\n/g, ' ').trim();
  } finally {
    inTableCell = prev;
  }
}

/**
 * A list can't start right under a line of text with an empty item, or with a number other
 * than 1 ("text\n- " is a heading underline, "text\n2. b" is more text): put a blank line first.
 */
function blankLineIfNeeded(state: MarkdownSerializerState, list: PMNode): void {
  const st = state as unknown as { closed: PMNode | null; flushClose(size?: number): void };
  if (!st.closed || st.closed.type !== schema.nodes.paragraph) return;
  const first = list.firstChild;
  const empty = !!first && first.childCount === 1 && isBlank(first.firstChild!);
  const numbered = list.type === schema.nodes.ordered_list && (list.attrs.order ?? 1) !== 1;
  if (empty || numbered) st.flushClose(2);
}

/** Markdown for one top-level block. Safe mode escapes everything that could be Markdown. */
/** Inline content that shows nothing a mark could change: spaces, line breaks, an empty formula. */
function blankInline(n: PMNode): boolean {
  return (n.isText && !/\S/.test(n.text ?? '')) || n.type === schema.nodes.hard_break || (n.type === schema.nodes.math_inline && !String(n.attrs.tex ?? '').trim());
}

/**
 * Tidies a block's inline formatting for writing, without changing how it looks:
 *
 * - emphasis written two ways side by side ("_a_" then "*b*") is one run to a reader, and is
 *   written as one: closing one and opening the other would run the delimiters together
 *   ("*a**b*"), which reads differently;
 * - bold, italic, strikethrough or highlight on nothing but spaces and line breaks can't be
 *   written (and doesn't show), so it's left off. (Written anyway, it comes out as empty
 *   pairs of delimiters, and prosemirror-markdown's removal of more than one such pair in a
 *   paragraph cuts the wrong text.)
 */
function normalizeInline(node: PMNode): PMNode {
  if (node.isLeaf) return node;
  if (!node.isTextblock) {
    let changed = false;
    const kids: PMNode[] = [];
    node.forEach((child) => {
      const next = normalizeInline(child);
      if (next !== child) changed = true;
      kids.push(next);
    });
    return changed ? node.copy(Fragment.from(kids)) : node;
  }
  const kids: PMNode[] = [];
  node.forEach((child) => {
    const prev = kids[kids.length - 1];
    if (prev) {
      const marks = child.marks.map((m) => {
        if (m.type !== schema.marks.em && m.type !== schema.marks.strong) return m;
        const p = m.type.isInSet(prev.marks);
        return p && !p.eq(m) ? p : m;
      });
      if (marks.some((m, i) => m !== child.marks[i])) child = child.mark(marks);
    }
    kids.push(child);
  });
  for (const type of [schema.marks.em, schema.marks.strong, schema.marks.strike, schema.marks.highlight]) {
    for (let i = 0; i < kids.length; ) {
      if (!type.isInSet(kids[i].marks)) {
        i++;
        continue;
      }
      let j = i;
      let blank = true;
      for (; j < kids.length && type.isInSet(kids[j].marks); j++) blank = blank && blankInline(kids[j]);
      if (blank) for (let k = i; k < j; k++) kids[k] = kids[k].mark(type.removeFromSet(kids[k].marks));
      i = j;
    }
  }
  return kids.some((k, i) => k !== node.child(i)) ? node.copy(Fragment.from(kids)) : node;
}

export function serializeBlock(node: PMNode, safe = false): string {
  const doc = schema.nodes.doc.create(null, [normalizeInline(node)]);
  const was = safeMode;
  safeMode = safe;
  try {
    return serializer.serialize(doc, { tightLists: true }).replace(/\n+$/, '');
  } finally {
    safeMode = was;
  }
}

/** Markdown for a whole document with no remembered source (tests, exports). */
export function serializePlain(doc: PMNode): string {
  return serializer.serialize(doc, { tightLists: true });
}
