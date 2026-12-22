// Every function that reads a whole note on the server must take time in proportion to its
// length, whatever is in it: the server does one thing at a time, and these run each time a
// note is saved. Before the December 2026 review, each input below held it up for seconds
// (findLinks on 128 KB of "[\": 3.3 s; codeRanges and findMath grew the same way).
import { describe, expect, it } from 'vitest';
import { allTags, codeRanges, fileTargets, findLinks, linkTargets, makeExcerpt, rebaseRelativeLinks, rewriteLinks } from '../src/markdown.js';
import { findMath } from '../../shared/math.js';

const SIZE = 200_000;
const rep = (s: string) => s.repeat(Math.ceil(SIZE / s.length)).slice(0, SIZE);

const inputs: Record<string, string> = {
  'backslash brackets': rep('[\\'),
  'open brackets': rep('['),
  'bracket parens': rep('[a]('),
  'angle destinations': rep('[a](<'),
  'images': rep('!['),
  'backticks': rep('`'),
  'backtick pairs': rep('`` ` '),
  'fence lines': rep('```\n'),
  'dollars': rep('$'),
  'dollar pairs': rep('$$\n'),
  'dollar words': rep('$a '),
  'tags': rep('#a/'),
  'wiki brackets': rep('[['),
  'open tags': rep('<img '),
  'open attributes': rep('<img src="a '),
  'attribute spaces': rep('<a href' + ' '.repeat(50)),
  'link definitions': rep('[a]:\n'),
  'file addresses': rep('/api/files/1/'),
  'mixed': rep('[`$<(\\#!]'),
};

const fns: Record<string, (t: string) => unknown> = {
  codeRanges: (t) => codeRanges(t),
  findMath: (t) => findMath(t, codeRanges(t)),
  findLinks: (t) => findLinks(t),
  allTags: (t) => allTags(t),
  linkTargets: (t) => linkTargets(t, 'a/b/note.md'),
  fileTargets: (t) => fileTargets(t, 1, 'a/b/note.md'),
  makeExcerpt: (t) => makeExcerpt(t, 'note'),
  rewriteLinks: (t) => rewriteLinks(t, (u) => `x/${u}`, (w) => `${w}!`),
  rebaseRelativeLinks: (t) => rebaseRelativeLinks(t, 'a/b/note.md', 'c/note.md'),
};

describe('reading a note takes time in proportion to its length', () => {
  for (const [name, fn] of Object.entries(fns)) {
    it(name, () => {
      let worst = { ms: 0, input: '' };
      for (const [label, text] of Object.entries(inputs)) {
        const t = performance.now();
        fn(text);
        const ms = performance.now() - t;
        if (ms > worst.ms) worst = { ms, input: label };
      }
      // About 20 ms on a laptop; the old code took seconds to minutes.
      expect(worst.ms, `slowest on "${worst.input}"`).toBeLessThan(1500);
    });
  }
});

describe('the faster parsers read notes as before', () => {
  it('finds links, skipping code and escaped brackets', () => {
    const text = 'See [a](one.md) and `[b](two.md)` and \\[c](three.md) and ![p](_attachments/p.png "Title") [[Wiki|alias]]\n```\n[d](four.md)\n```\n';
    expect(findLinks(text).map((l) => `${l.kind}:${l.target}`)).toEqual(['md:one.md', 'md:_attachments/p.png', 'wiki:Wiki']);
  });

  it('rewrites links keeping their text, title, heading and alias', () => {
    const text = '![alt *x*](<a b.png> "T") [l](<c.md>) [[Old#Part|shown]]';
    const out = rewriteLinks(
      text,
      (u) => `moved/${u}`,
      (w) => (w === 'Old' ? 'New' : null),
    );
    expect(out).toBe('![alt *x*](<moved/a b.png> "T") [l](moved/c.md) [[New#Part|shown]]');
  });

  it('reads inline code the way the renderer does', () => {
    const text = 'a ``x ` y`` b `c` d ``` e\n\nf `g';
    const spans = codeRanges(text).map(([a, b]) => text.slice(a, b));
    expect(spans).toEqual(['``x ` y``', '`c`']);
  });
});
