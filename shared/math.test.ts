import { describe, expect, it } from 'vitest';
import { findMath, matchBlockMath, matchInlineMath, texToPlain } from './math.js';
import { allTags, makeExcerpt } from '../server/src/markdown.js';

const DLA = `$$ DLA = { 47 \\over C_f  \\sqrt{Mp} } $$
---
DLA = Diffraction Limited Aperture
Cf = 35mm Crop Factor ( APS-C = 1.6 )
Mp = Megapixels

---
Ex:
Canon R6 - 20.1 MP - 1x Crop Factor
$$ { 47 \\over 1 \\sqrt{20.1} } = 10.48 $$
Actual DLA of R6 = f / 10.6

---
Ex:
Fujifilm GFX 100S - 102 MP - 0.79x Crop Factor
$$ { 47 \\over 0.79 \\sqrt{102} } = 5.89 $$
Actual DLA of GFX 100S = f / ?`;

describe('finding math', () => {
  it('finds display math on its own line, also in the middle of a paragraph', () => {
    const m = findMath(DLA);
    expect(m.map((x) => x.tex)).toEqual(['DLA = { 47 \\over C_f  \\sqrt{Mp} }', '{ 47 \\over 1 \\sqrt{20.1} } = 10.48', '{ 47 \\over 0.79 \\sqrt{102} } = 5.89']);
    expect(m.every((x) => x.display)).toBe(true);
  });

  it('reads multi-line display math and leaves an unclosed $$ alone', () => {
    const lines = ['$$', 'a = b', '\\\\ c = d', '$$', 'after'];
    expect(matchBlockMath((i) => lines[i] ?? null, 0)).toEqual({ lastLine: 3, tex: 'a = b\n\\\\ c = d' });
    const open = ['$$', 'no end'];
    expect(matchBlockMath((i) => open[i] ?? null, 0)).toBeNull();
  });

  it('follows the dollar-sign rules for inline math', () => {
    expect(matchInlineMath('$x^2$ more', 0)).toEqual({ end: 5, tex: 'x^2', display: false });
    expect(findMath('It costs $5 and $10 today.')).toEqual([]);
    expect(findMath('Price $5 and $10, inline $E=mc^2$ ok').map((x) => x.tex)).toEqual(['E=mc^2']);
    expect(findMath('US$100 or US$200')).toEqual([]);
    expect(findMath('Escaped \\$x$ is text')).toEqual([]);
    expect(findMath('a $ b $ c')).toEqual([]);
    expect(findMath('inline $$\\sum x$$ display').map((x) => [x.tex, x.display])).toEqual([['\\sum x', true]]);
    expect(findMath('two $a$ and $b$').map((x) => x.tex)).toEqual(['a', 'b']);
    expect(findMath('no\n\nspan $a\n\nb$')).toEqual([]);
  });

  it('ignores dollars in code', () => {
    expect(findMath('`$a$` and\n```\n$$\nx\n$$\n```\n', [[0, 5], [10, 26]])).toEqual([]);
  });
});

describe('math on the server', () => {
  it('ignores tags inside math', () => {
    expect(allTags('Price $\\#1$ and #real')).toEqual(['real']);
  });

  it('makes readable excerpts', () => {
    expect(texToPlain('{ 47 \\over C_f  \\sqrt{Mp} }')).toBe('47 / C_f √Mp');
    expect(texToPlain('\\frac{a}{b} \\times \\pi')).toBe('a/b × π');
    const ex = makeExcerpt(DLA, 'DLA');
    expect(ex.startsWith('DLA = 47 / Cf √Mp DLA = Diffraction Limited Aperture')).toBe(true);
    expect(ex).not.toContain('$');
    expect(ex).not.toContain('---');
  });
});
