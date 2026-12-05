import { type MarkSpec, type NodeSpec, Schema } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';

/**
 * The rich editor's document model. Everything in it maps to Markdown DogEar can write back:
 * CommonMark plus tables, task lists, strikethrough, ==highlights==, math and [[wiki links]].
 * Whatever has no visual form (front matter, raw HTML) is kept as an untouchable block.
 */

const table = tableNodes({
  tableGroup: 'block',
  cellContent: 'inline*',
  cellAttributes: {
    align: {
      default: null,
      getFromDOM: (dom) => (dom as HTMLElement).style.textAlign || null,
      setDOMAttr: (value, attrs) => {
        if (value) attrs.style = `${(attrs.style as string | undefined) ?? ''}text-align: ${value};`;
      },
    },
  },
});

const nodes: Record<string, NodeSpec> = {
  doc: { content: 'block+' },

  paragraph: {
    content: 'inline*',
    group: 'block',
    parseDOM: [{ tag: 'p' }],
    toDOM: () => ['p', 0],
  },

  heading: {
    attrs: { level: { default: 1 } },
    content: 'inline*',
    group: 'block',
    defining: true,
    parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, attrs: { level } })),
    toDOM: (node) => [`h${node.attrs.level}`, 0],
  },

  blockquote: {
    content: 'block+',
    group: 'block',
    defining: true,
    parseDOM: [{ tag: 'blockquote' }],
    toDOM: () => ['blockquote', 0],
  },

  horizontal_rule: {
    attrs: { markup: { default: '---' } },
    group: 'block',
    parseDOM: [{ tag: 'hr' }],
    toDOM: () => ['div', { class: 'hr' }, ['hr']],
  },

  code_block: {
    attrs: { params: { default: '' }, fence: { default: '```' } },
    content: 'text*',
    marks: '',
    group: 'block',
    code: true,
    defining: true,
    parseDOM: [{ tag: 'pre', preserveWhitespace: 'full', getAttrs: (dom) => ({ params: (dom as HTMLElement).getAttribute('data-params') ?? '' }) }],
    toDOM: (node) => ['pre', node.attrs.params ? { 'data-params': node.attrs.params } : {}, ['code', 0]],
  },

  math_block: {
    attrs: { tex: { default: '' } },
    group: 'block',
    atom: true,
    selectable: true,
    parseDOM: [{ tag: 'div.math-block', getAttrs: (dom) => ({ tex: (dom as HTMLElement).getAttribute('data-tex') ?? '' }) }],
    toDOM: (node) => ['div', { class: 'math-block', 'data-tex': node.attrs.tex }, node.attrs.tex],
  },

  bullet_list: {
    attrs: { tight: { default: true }, bullet: { default: '-' } },
    content: 'list_item+',
    group: 'block',
    parseDOM: [{ tag: 'ul', getAttrs: (dom) => ({ tight: (dom as HTMLElement).hasAttribute('data-tight') }) }],
    toDOM: (node) => ['ul', node.attrs.tight ? { 'data-tight': 'true' } : {}, 0],
  },

  ordered_list: {
    attrs: { order: { default: 1 }, tight: { default: true }, delim: { default: '.' } },
    content: 'list_item+',
    group: 'block',
    parseDOM: [
      {
        tag: 'ol',
        getAttrs: (dom) => ({
          order: (dom as HTMLElement).hasAttribute('start') ? Number((dom as HTMLElement).getAttribute('start')) : 1,
          tight: (dom as HTMLElement).hasAttribute('data-tight'),
        }),
      },
    ],
    toDOM: (node) => ['ol', { ...(node.attrs.order === 1 ? {} : { start: node.attrs.order }), ...(node.attrs.tight ? { 'data-tight': 'true' } : {}) }, 0],
  },

  list_item: {
    // checked: null for a plain item, true or false for a task.
    attrs: { checked: { default: null } },
    content: 'paragraph block*',
    defining: true,
    parseDOM: [
      {
        tag: 'li',
        getAttrs: (dom) => {
          const v = (dom as HTMLElement).getAttribute('data-checked');
          return { checked: v === null ? null : v === 'true' };
        },
      },
    ],
    toDOM: (node) => ['li', node.attrs.checked === null ? {} : { 'data-checked': String(node.attrs.checked), class: 'task' }, 0],
  },

  ...table,

  front_matter: {
    attrs: { raw: { default: '' } },
    group: 'block',
    atom: true,
    selectable: false,
    toDOM: (node) => ['div', { class: 'front-matter' }, node.attrs.raw],
  },

  html_block: {
    attrs: { raw: { default: '' } },
    group: 'block',
    atom: true,
    toDOM: (node) => ['div', { class: 'raw-block' }, node.attrs.raw],
  },

  text: { group: 'inline' },

  image: {
    inline: true,
    attrs: { src: { default: '' }, alt: { default: null }, title: { default: null } },
    group: 'inline',
    draggable: true,
    parseDOM: [
      {
        tag: 'img[src]',
        getAttrs: (dom) => ({
          src: (dom as HTMLElement).getAttribute('data-src') ?? (dom as HTMLElement).getAttribute('src'),
          title: (dom as HTMLElement).getAttribute('title'),
          alt: (dom as HTMLElement).getAttribute('alt'),
        }),
      },
    ],
    toDOM: (node) => ['img', { 'data-src': node.attrs.src, alt: node.attrs.alt, title: node.attrs.title }],
  },

  hard_break: {
    // markup: how the break was written. "\n" is a plain line break (Joplin-style), the
    // others are CommonMark's backslash and two-space breaks.
    attrs: { markup: { default: '\n' } },
    inline: true,
    group: 'inline',
    selectable: false,
    parseDOM: [{ tag: 'br' }],
    toDOM: () => ['br'],
  },

  math_inline: {
    attrs: { tex: { default: '' }, display: { default: false } },
    inline: true,
    group: 'inline',
    atom: true,
    parseDOM: [{ tag: 'span.math-inline', getAttrs: (dom) => ({ tex: (dom as HTMLElement).getAttribute('data-tex') ?? '' }) }],
    toDOM: (node) => ['span', { class: 'math-inline', 'data-tex': node.attrs.tex }, node.attrs.tex],
  },

  wiki_link: {
    // raw: everything between the brackets ("Note#Heading|label").
    attrs: { raw: { default: '' } },
    inline: true,
    group: 'inline',
    atom: true,
    parseDOM: [{ tag: 'a.wiki', getAttrs: (dom) => ({ raw: (dom as HTMLElement).getAttribute('data-raw') ?? '' }) }],
    toDOM: (node) => ['a', { class: 'wiki', 'data-raw': node.attrs.raw }, wikiLabel(node.attrs.raw)],
  },

  html_inline: {
    attrs: { raw: { default: '' } },
    inline: true,
    group: 'inline',
    atom: true,
    toDOM: (node) => ['span', { class: 'raw-inline' }, node.attrs.raw],
  },
};

const marks: Record<string, MarkSpec> = {
  link: {
    attrs: { href: {}, title: { default: null }, auto: { default: false } },
    inclusive: false,
    parseDOM: [{ tag: 'a[href]', getAttrs: (dom) => ({ href: (dom as HTMLElement).getAttribute('href'), title: (dom as HTMLElement).getAttribute('title') }) }],
    toDOM: (mark) => ['a', { href: mark.attrs.href, title: mark.attrs.title, rel: 'noopener noreferrer nofollow' }, 0],
  },
  em: {
    attrs: { markup: { default: '*' } },
    parseDOM: [{ tag: 'i' }, { tag: 'em' }],
    toDOM: () => ['em', 0],
  },
  strong: {
    attrs: { markup: { default: '**' } },
    parseDOM: [{ tag: 'b' }, { tag: 'strong' }],
    toDOM: () => ['strong', 0],
  },
  strike: {
    parseDOM: [{ tag: 's' }, { tag: 'del' }],
    toDOM: () => ['s', 0],
  },
  highlight: {
    parseDOM: [{ tag: 'mark' }],
    toDOM: () => ['mark', 0],
  },
  code: {
    parseDOM: [{ tag: 'code' }],
    toDOM: () => ['code', 0],
  },
};

export const schema = new Schema({ nodes, marks });

/** What a [[wiki link]] shows: its label, or the note title without the #heading. */
export function wikiLabel(raw: string): string {
  const bar = raw.indexOf('|');
  if (bar >= 0) return raw.slice(bar + 1).trim();
  return raw.split('#')[0].trim() || raw;
}

export function wikiTarget(raw: string): string {
  return raw.split('|')[0].split('#')[0].trim();
}
