/**
 * Where the math is in a Markdown note, with the rules Joplin and Pandoc use, shared by the
 * server (so tags and links inside math are ignored), the web app and the phone editor.
 *
 * - `$$…$$` on its own line, or opening on one line and closing on a later one, is display
 *   math. It can start in the middle of a paragraph, as Joplin allows.
 * - `$…$` inside a line is inline math. The opening `$` is followed by a non-space, and the
 *   next `$` closes it, which it can only do if it follows a non-space and isn't followed
 *   by a digit; so "$5 and $10" is text, and "$5 and $E=mc^2$" has one formula.
 * - `$$…$$` inside a line is display math too.
 * - `\$` is a dollar sign.
 */

const DOLLAR = 36;
const BACKSLASH = 92;
const MAX_BLOCK_LINES = 1000;

export interface BlockMath {
  /** Index of the line holding the closing `$$`. */
  lastLine: number;
  tex: string;
}

/** A `$$` line that opens display math: indented at most three spaces. */
export function opensBlockMath(line: string): boolean {
  return /^ {0,3}\$\$/.test(line);
}

/**
 * Display math starting at line `i`, or null. `lineAt` returns a line's text (without its
 * newline), or null past the end. An unclosed `$$` isn't math.
 */
export function matchBlockMath(lineAt: (i: number) => string | null, i: number): BlockMath | null {
  const first = lineAt(i);
  if (first === null || !opensBlockMath(first)) return null;
  const rest = first.replace(/^ {0,3}\$\$/, '');
  const trimmed = rest.trim();
  // $$ … $$ on one line. A line of just "$$" opens a block instead.
  if (trimmed.length >= 2 && trimmed.endsWith('$$') && !trimmed.endsWith('\\$$')) return { lastLine: i, tex: trimmed.slice(0, -2).trim() };
  const parts = [rest];
  for (let j = i + 1; j < i + MAX_BLOCK_LINES; j++) {
    const line = lineAt(j);
    if (line === null) return null;
    const end = line.trimEnd();
    if (end.endsWith('$$') && !end.endsWith('\\$$')) {
      parts.push(end.slice(0, -2));
      return { lastLine: j, tex: parts.join('\n').trim() };
    }
    parts.push(line);
  }
  return null;
}

export interface InlineMath {
  /** Position just after the closing delimiter. */
  end: number;
  tex: string;
  display: boolean;
}

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

/** Inline math starting at `pos` (which holds a `$`), within `src` up to `max`, or null. */
export function matchInlineMath(src: string, pos: number, max = src.length): InlineMath | null {
  if (src.charCodeAt(pos) !== DOLLAR) return null;
  const display = src.charCodeAt(pos + 1) === DOLLAR;
  const start = pos + (display ? 2 : 1);
  if (start >= max) return null;
  const c = src.charCodeAt(start);
  if (isSpace(c) && !display) return null;
  if (!display && c === DOLLAR) return null;
  for (let i = start; i < max; i++) {
    const ch = src.charCodeAt(i);
    if (ch === BACKSLASH) {
      i++;
      continue;
    }
    if (ch === 10 && i + 1 < max && (src.charCodeAt(i + 1) === 10 || (src.charCodeAt(i + 1) === 13 && src.charCodeAt(i + 2) === 10))) return null;
    if (ch !== DOLLAR) continue;
    if (display) {
      if (src.charCodeAt(i + 1) !== DOLLAR) continue;
      const tex = src.slice(start, i).trim();
      return tex ? { end: i + 2, tex, display: true } : null;
    }
    // As in TeX, the next $ ends the math. If it can't (a space before it, a digit after
    // it), this was never math: "$5 and $10" is money, not "5 and ".
    if (isSpace(src.charCodeAt(i - 1))) return null;
    const next = src.charCodeAt(i + 1);
    if (next >= 48 && next <= 57) return null;
    return { end: i + 1, tex: src.slice(start, i), display: false };
  }
  return null;
}

export interface MathSpan {
  from: number;
  to: number;
  tex: string;
  display: boolean;
}

/** Sorted, non-overlapping ranges covering the same positions as `ranges`. */
export function mergeRanges(ranges: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const sorted = ranges.map(([a, b]): [number, number] => [a, b]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: Array<[number, number]> = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) {
      if (r[1] > last[1]) last[1] = r[1];
    } else out.push(r);
  }
  return out;
}

/** Index of the first range (of sorted, non-overlapping ranges) that starts after `pos`. */
function firstAfter(pos: number, ranges: ReadonlyArray<readonly [number, number]>): number {
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid][0] <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Whether `pos` is in one of the ranges, which must be sorted and non-overlapping (see mergeRanges). */
export function insideRanges(pos: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  const i = firstAfter(pos, ranges) - 1;
  return i >= 0 && pos < ranges[i][1];
}

/**
 * Every piece of math in a whole note. `skip` holds ranges (code) where there's none.
 * Takes time in proportion to the note's length, whatever is in it: this runs on the server
 * every time a note is saved, so a note full of dollar signs mustn't hold everyone up.
 */
export function findMath(text: string, skip: ReadonlyArray<readonly [number, number]> = []): MathSpan[] {
  const out: MathSpan[] = [];
  const skipped = mergeRanges(skip);
  const lines = text.split('\n');
  const starts: number[] = [];
  let off = 0;
  for (const l of lines) {
    starts.push(off);
    off += l.length + 1;
  }
  const lineAt = (j: number) => (j < lines.length ? lines[j].replace(/\r$/, '') : null);
  // For each line, the next line at or after it that could close a block: looked up instead
  // of searched for, so a note of unclosed `$$` lines doesn't scan a thousand lines for each.
  const nextCloser = new Int32Array(lines.length + 1).fill(-1);
  for (let j = lines.length - 1; j >= 0; j--) {
    const end = (lineAt(j) as string).trimEnd();
    nextCloser[j] = end.endsWith('$$') && !end.endsWith('\\$$') ? j : nextCloser[j + 1];
  }
  const blocks: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!opensBlockMath(lines[i]) || insideRanges(starts[i], skipped)) continue;
    const closer = nextCloser[i + 1];
    const reachable = closer !== -1 && closer - i < MAX_BLOCK_LINES;
    // With no closing line in reach, only `$$ … $$` on this one line can be math.
    const m = matchBlockMath(reachable ? lineAt : (j) => (j === i ? lineAt(j) : null), i);
    if (!m) continue;
    const from = starts[i];
    const to = starts[m.lastLine] + lines[m.lastLine].length;
    out.push({ from, to, tex: m.tex, display: true });
    blocks.push([from, to]);
    i = m.lastLine;
  }
  const taken = mergeRanges([...skipped, ...blocks]);
  for (let i = text.indexOf('$'); i >= 0 && i < text.length; i = text.indexOf('$', i + 1)) {
    if (insideRanges(i, taken)) continue;
    let slashes = 0;
    for (let k = i - 1; k >= 0 && text.charCodeAt(k) === BACKSLASH; k--) slashes++;
    if (slashes % 2 === 1) continue;
    const m = matchInlineMath(text, i);
    if (!m) {
      if (text.charCodeAt(i + 1) === DOLLAR) i++;
      continue;
    }
    // Math never runs into code or a block that starts after it.
    const next = firstAfter(i, taken);
    if (next < taken.length && taken[next][0] < m.end) continue;
    out.push({ from: i, to: m.end, tex: m.tex, display: m.display });
    i = m.end - 1;
  }
  return out.sort((a, b) => a.from - b.from);
}

const SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ',
  upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ',
  Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
  approx: '≈', equiv: '≡', propto: '∝', infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', degree: '°', circ: '°', ldots: '…', cdots: '⋯',
};

/** A plain-text reading of TeX for excerpts and search snippets: `{47 \over C_f \sqrt{Mp}}` → `47 / C_f √Mp`. */
export function texToPlain(tex: string): string {
  let s = tex;
  for (let n = 0; n < 4; n++) {
    s = s
      .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2')
      .replace(/\\sqrt\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g, '√$1')
      .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|textbf|textit)\s*\{([^{}]*)\}/g, '$1');
  }
  s = s
    .replace(/\\over\b/g, '/')
    .replace(/\\(left|right|big|Big|bigg|Bigg)\b/g, '')
    .replace(/\\[,;:! ]|\\quad\b|\\qquad\b/g, ' ')
    .replace(/\\([A-Za-z]+)/g, (_m, name: string) => SYMBOLS[name] ?? name)
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}
