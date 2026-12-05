import type { MarkdownIt, StateBlock, StateInline } from 'markdown-it';
import { matchBlockMath, matchInlineMath, opensBlockMath } from '../../../shared/math';

/**
 * markdown-it rules shared by the reading view and the rich editor, so a note reads the
 * same everywhere: math, ==highlights== and [[wiki links]].
 */

/** `$$ … $$` display math (on its own lines, or interrupting a paragraph) and `$ … $` inline math. */
export function mathPlugin(md: MarkdownIt): void {
  md.block.ruler.before(
    'fence',
    'math_block',
    (state: StateBlock, startLine: number, endLine: number, silent: boolean) => {
      // A line's text after its indentation (and after any > or list markers around it).
      const lineText = (i: number): string | null => (i < endLine ? state.src.slice(state.bMarks[i] + state.tShift[i], state.eMarks[i]) : null);
      if (state.sCount[startLine] - state.blkIndent >= 4) return false;
      const first = lineText(startLine);
      if (first === null || !opensBlockMath(first)) return false;
      const m = matchBlockMath(lineText, startLine);
      if (!m) return false;
      if (silent) return true;
      const token = state.push('math_block', 'div', 0);
      token.block = true;
      token.content = m.tex;
      token.markup = '$$';
      token.map = [startLine, m.lastLine + 1];
      state.line = m.lastLine + 1;
      return true;
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  );

  md.inline.ruler.after('escape', 'math_inline', (state: StateInline, silent: boolean) => {
    if (state.src.charCodeAt(state.pos) !== 0x24) return false;
    const m = matchInlineMath(state.src, state.pos, state.posMax);
    if (!m) return false;
    if (!silent) {
      const token = state.push(m.display ? 'math_inline_display' : 'math_inline', 'span', 0);
      token.content = m.tex;
      token.markup = m.display ? '$$' : '$';
    }
    state.pos = m.end;
    return true;
  });

  const esc = md.utils.escapeHtml;
  md.renderer.rules.math_block = (tokens, i) => `<div class="math math-display" data-tex="${esc(tokens[i].content)}">${esc(tokens[i].content)}</div>\n`;
  md.renderer.rules.math_inline = (tokens, i) => `<span class="math math-inline" data-tex="${esc(tokens[i].content)}">${esc(tokens[i].content)}</span>`;
  md.renderer.rules.math_inline_display = (tokens, i) =>
    `<span class="math math-display" data-tex="${esc(tokens[i].content)}">${esc(tokens[i].content)}</span>`;
}

/** `==highlighted==` text, as in Joplin and Obsidian. */
export function highlightPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('emphasis', 'highlight', (state: StateInline, silent: boolean) => {
    const src = state.src;
    const start = state.pos;
    if (src.charCodeAt(start) !== 0x3d || src.charCodeAt(start + 1) !== 0x3d) return false;
    if (src.charCodeAt(start + 2) === 0x3d || /\s/.test(src.charAt(start + 2))) return false;
    // It ends at the next "==" that closes something: not escaped, and not after a space
    // ("==a == b==" is one highlight, as in Joplin).
    let end = -1;
    for (let i = start + 2; i < state.posMax - 1; i++) {
      const c = src.charCodeAt(i);
      if (c === 0x5c) i++;
      else if (c === 0x3d && i > start + 2 && src.charCodeAt(i + 1) === 0x3d && !/\s/.test(src.charAt(i - 1))) {
        end = i;
        break;
      }
    }
    if (end < 0) return false;
    const inner = src.slice(start + 2, end);
    if (/\n\s*\n/.test(inner)) return false;
    if (!silent) {
      const open = state.push('mark_open', 'mark', 1);
      open.markup = '==';
      const oldMax = state.posMax;
      state.pos = start + 2;
      state.posMax = end;
      state.md.inline.tokenize(state);
      state.posMax = oldMax;
      const close = state.push('mark_close', 'mark', -1);
      close.markup = '==';
    }
    state.pos = end + 2;
    return true;
  });
}

/** `[[Note title]]`, `[[Note title|label]]`, `[[Note title#Heading]]`. */
export function wikiLinkPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('link', 'wikilink', (state: StateInline, silent: boolean) => {
    const src = state.src;
    const start = state.pos;
    if (src.charCodeAt(start) !== 0x5b || src.charCodeAt(start + 1) !== 0x5b) return false;
    const end = src.indexOf(']]', start + 2);
    if (end < 0 || end > state.posMax - 2) return false;
    const inner = src.slice(start + 2, end);
    if (!inner || /[[\]\n]/.test(inner)) return false;
    if (!silent) {
      const [targetPart, alias] = inner.split('|');
      const target = targetPart.split('#')[0].trim();
      const open = state.push('wikilink_open', 'a', 1);
      open.attrSet('data-wiki', target);
      open.attrSet('href', '#');
      open.attrSet('class', 'wikilink');
      open.meta = { raw: inner };
      const text = state.push('text', '', 0);
      text.content = (alias ?? targetPart).trim();
      state.push('wikilink_close', 'a', -1);
    }
    state.pos = end + 2;
    return true;
  });
}
