import type { BlockContext, Element, InlineContext, Line, MarkdownConfig } from '@lezer/markdown';
import { tags } from '@lezer/highlight';
import { matchInlineMath } from '../../../shared/math';

/**
 * Markdown syntax the CodeMirror parser doesn't know by default, matching the reading view:
 * `$$ … $$` display math (which, like in Joplin, can interrupt a paragraph, so a `---` after
 * it is a divider and not a heading underline), `$ … $` inline math and `==highlights==`.
 */

function opensMath(line: Line): boolean {
  return line.indent - line.baseIndent < 4 && line.text.charCodeAt(line.pos) === 36 && line.text.charCodeAt(line.pos + 1) === 36;
}

function closes(text: string): boolean {
  const t = text.trimEnd();
  return t.endsWith('$$') && !t.endsWith('\\$$');
}

const Punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~\xA1‐-‧]/;
const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' };

export const dogearMarkdown: MarkdownConfig = {
  defineNodes: [
    { name: 'BlockMath', block: true, style: tags.special(tags.content) },
    { name: 'InlineMath', style: tags.special(tags.content) },
    { name: 'MathMark', style: tags.processingInstruction },
    { name: 'Highlight' },
    { name: 'HighlightMark', style: tags.processingInstruction },
  ],
  parseBlock: [
    {
      name: 'BlockMath',
      before: 'FencedCode',
      parse(cx: BlockContext, line: Line) {
        if (!opensMath(line)) return false;
        const from = cx.lineStart + line.pos;
        const marks: Element[] = [cx.elt('MathMark', from, from + 2)];
        const rest = line.text.slice(line.pos + 2).trim();
        if (rest.length >= 2 && closes(rest)) {
          const to = cx.lineStart + line.text.trimEnd().length;
          marks.push(cx.elt('MathMark', to - 2, to));
          cx.nextLine();
          cx.addElement(cx.elt('BlockMath', from, to, marks));
          return true;
        }
        // Stay inside the surrounding block (a quote or list) as fenced code does.
        const inside = () => ((line as unknown as { depth?: number }).depth ?? cx.depth) >= cx.depth;
        while (cx.nextLine() && inside()) {
          if (closes(line.text)) {
            const to = cx.lineStart + line.text.trimEnd().length;
            marks.push(cx.elt('MathMark', to - 2, to));
            cx.nextLine();
            break;
          }
        }
        cx.addElement(cx.elt('BlockMath', from, cx.prevLineEnd(), marks));
        return true;
      },
      endLeaf(_cx: BlockContext, line: Line) {
        return opensMath(line);
      },
    },
  ],
  parseInline: [
    {
      name: 'InlineMath',
      before: 'Emphasis',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== 36) return -1;
        const m = matchInlineMath(cx.text, pos - cx.offset, cx.text.length);
        if (!m) return -1;
        const open = m.display ? 2 : 1;
        const end = cx.offset + m.end;
        return cx.addElement(cx.elt('InlineMath', pos, end, [cx.elt('MathMark', pos, pos + open), cx.elt('MathMark', end - open, end)]));
      },
    },
    {
      name: 'Highlight',
      after: 'Emphasis',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
        const before = cx.slice(pos - 1, pos);
        const after = cx.slice(pos + 2, pos + 3);
        const sBefore = /\s|^$/.test(before);
        const sAfter = /\s|^$/.test(after);
        const pBefore = Punctuation.test(before);
        const pAfter = Punctuation.test(after);
        return cx.addDelimiter(HighlightDelim, pos, pos + 2, !sAfter && (!pAfter || sBefore || pBefore), !sBefore && (!pBefore || sAfter || pAfter));
      },
    },
  ],
};
