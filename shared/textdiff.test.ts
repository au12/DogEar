import { describe, expect, it } from 'vitest';
import { applyParts, boundedDiff } from './textdiff.js';

let seed = 1;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const WORDS = 'note the of a fence quote 🙂 é plan\n'.split(' ');
const text = (n: number) => {
  let s = '';
  while (s.length < n) s += WORDS[Math.floor(rnd() * WORDS.length)] + (rnd() < 0.1 ? '\n' : ' ');
  return s.slice(0, n);
};

describe('boundedDiff', () => {
  it('always turns the old text into the new one', () => {
    const alphabet = ['a', 'b', ' ', '\n', '🙂', 'é', '\ud83d', '\ude42'];
    for (let i = 0; i < 5000; i++) {
      const r = () => Array.from({ length: Math.floor(rnd() * 24) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
      const a = r();
      const b = r();
      expect(applyParts(a, boundedDiff(a, b))).toBe(b);
    }
  });

  it('keeps a small edit small in a big note', () => {
    const a = text(300_000);
    const b = `${a.slice(0, 150_000)}INSERTED${a.slice(150_003)}`;
    const parts = boundedDiff(a, b);
    expect(applyParts(a, parts)).toBe(b);
    expect(parts.filter(([op]) => op !== 0).reduce((n, [, s]) => n + s.length, 0)).toBeLessThan(20);
  });

  it('stays quick on big unrelated texts', () => {
    // fast-diff alone took about 40 seconds for 80 KB, longer than a minute for more.
    for (const n of [20_000, 80_000, 400_000]) {
      const a = text(n);
      const b = text(n);
      const t = performance.now();
      const parts = boundedDiff(a, b);
      expect(performance.now() - t).toBeLessThan(2000);
      expect(applyParts(a, parts)).toBe(b);
    }
  });
});
