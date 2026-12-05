import MarkdownIt, { type StateCore, type StateInline } from 'markdown-it';
import DOMPurify from 'dompurify';

const md = new MarkdownIt({ html: true, linkify: true, typographer: false, breaks: false });

// [[Note title]], [[Note title|label]], [[Note title#Heading]]
md.inline.ruler.before('link', 'wikilink', (state: StateInline, silent: boolean) => {
  const src = state.src;
  const start = state.pos;
  if (src.charCodeAt(start) !== 0x5b || src.charCodeAt(start + 1) !== 0x5b) return false;
  const end = src.indexOf(']]', start + 2);
  if (end < 0) return false;
  const inner = src.slice(start + 2, end);
  if (!inner || /[[\]\n]/.test(inner)) return false;
  if (!silent) {
    const [targetPart, alias] = inner.split('|');
    const target = targetPart.split('#')[0].trim();
    const open = state.push('wikilink_open', 'a', 1);
    open.attrSet('data-wiki', target);
    open.attrSet('href', '#');
    open.attrSet('class', 'wikilink');
    const text = state.push('text', '', 0);
    text.content = (alias ?? targetPart).trim();
    state.push('wikilink_close', 'a', -1);
  }
  state.pos = end + 2;
  return true;
});

// - [ ] tasks → checkboxes that remember which source line they came from.
md.core.ruler.after('inline', 'tasks', (state: StateCore) => {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    const inline = tokens[i];
    if (inline.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
    const m = /^\[([ xX])\]\s/.exec(inline.content);
    if (!m || !inline.children?.length) continue;
    const first = inline.children[0];
    if (first.type !== 'text' || !first.content.startsWith(m[0].slice(0, 3))) continue;
    first.content = first.content.slice(m[0].length - 1).replace(/^\s/, '');
    const box = new state.Token('html_inline', '', 0);
    const line = tokens[i - 2].map?.[0] ?? 0;
    box.content = `<input type="checkbox" data-task-line="${line}"${m[1] === ' ' ? '' : ' checked'}>`;
    inline.children.unshift(box);
    tokens[i - 2].attrJoin('class', `task${m[1] === ' ' ? '' : ' task-done'}`);
  }
});

export function stripFrontMatter(text: string): { body: string; offsetLines: number; tags: string[] } {
  if (!text.startsWith('---')) return { body: text, offsetLines: 0, tags: [] };
  const lines = text.split('\n');
  if (lines[0].trim() !== '---') return { body: text, offsetLines: 0, tags: [] };
  for (let i = 1; i < Math.min(lines.length, 200); i++) {
    const t = lines[i].trim();
    if (t === '---' || t === '...') {
      const fm = lines.slice(1, i).join('\n');
      const tags: string[] = [];
      const inline = /^tags\s*:\s*\[(.*)\]\s*$/im.exec(fm);
      if (inline) tags.push(...inline[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean));
      else {
        const block = /^tags\s*:\s*\n((?:\s*-\s*.+\n?)+)/im.exec(fm);
        if (block) tags.push(...block[1].split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim().replace(/^["']|["']$/g, '')).filter(Boolean));
      }
      return { body: lines.slice(i + 1).join('\n'), offsetLines: i + 1, tags };
    }
  }
  return { body: text, offsetLines: 0, tags: [] };
}

export interface Rendered {
  html: string;
  offsetLines: number;
  tags: string[];
}

export function renderMarkdown(text: string): Rendered {
  const { body, offsetLines, tags } = stripFrontMatter(text);
  const raw = md.render(body);
  const html = DOMPurify.sanitize(raw, {
    ADD_ATTR: ['data-wiki', 'data-task-line'],
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option', 'iframe', 'frame', 'object', 'embed', 'base', 'meta', 'link'],
    FORBID_ATTR: ['style', 'srcset'],
    ALLOW_DATA_ATTR: false,
  });
  return { html, offsetLines, tags };
}
