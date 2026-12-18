import diff from 'fast-diff';

/** One piece of an edit: -1 delete, 0 keep, 1 insert, as fast-diff has it. */
export type DiffPart = [op: -1 | 0 | 1, text: string];

/**
 * fast-diff's time grows with the size of the change times the length of the text: for two
 * unrelated 80 KB texts it takes about 40 seconds, and the server does one thing at a time. A
 * diff is only worked out character by character while (changed part of the old text) × (of the
 * new one) stays under this, which is about a tenth of a second at worst.
 */
const CHAR_BUDGET = 4_000_000;
/** The same for whole lines, when the changed part is too big for the above. */
const LINE_BUDGET = 4_000_000;
/** Line mode gives each different line one character; past this many it gives up. */
const MAX_LINES = 60_000;

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * The edit that turns `a` into `b`: the smallest one when that's quick to find, and otherwise
 * one that changes whole lines, or at worst everything between the parts that match at the
 * start and the end. Applying the parts in order to `a` always gives exactly `b`.
 */
export function boundedDiff(a: string, b: string): DiffPart[] {
  if (a === b) return a ? [[0, a]] : [];
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  // Never split a surrogate pair between the kept start and the change.
  if (p > 0 && p < max && isHigh(a.charCodeAt(p - 1))) p--;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  if (s > 0 && isLow(a.charCodeAt(a.length - s))) s--;
  const out: DiffPart[] = [];
  if (p) out.push([0, a.slice(0, p)]);
  for (const part of middle(a.slice(p, a.length - s), b.slice(p, b.length - s))) push(out, part);
  if (s) push(out, [0, a.slice(a.length - s)]);
  return out;
}

function push(out: DiffPart[], part: DiffPart): void {
  if (!part[1]) return;
  const last = out[out.length - 1];
  if (last && last[0] === part[0]) last[1] += part[1];
  else out.push([part[0], part[1]]);
}

/** Half of a surrogate pair on its own: fast-diff recurses until the stack runs out on these. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function chars(a: string, b: string): DiffPart[] {
  if (LONE_SURROGATE.test(a) || LONE_SURROGATE.test(b)) return replaceAll(a, b);
  try {
    return diff(a, b) as DiffPart[];
  } catch {
    return replaceAll(a, b);
  }
}

function replaceAll(a: string, b: string): DiffPart[] {
  const out: DiffPart[] = [];
  push(out, [-1, a]);
  push(out, [1, b]);
  return out;
}

function middle(a: string, b: string): DiffPart[] {
  if (!a) return b ? [[1, b]] : [];
  if (!b) return [[-1, a]];
  if (a.length * b.length <= CHAR_BUDGET) return chars(a, b);
  return lines(a, b) ?? replaceAll(a, b);
}

/** Diffs whole lines, then the characters inside each changed stretch while the budget lasts. */
function lines(a: string, b: string): DiffPart[] | null {
  const la = a.split(/(?<=\n)/);
  const lb = b.split(/(?<=\n)/);
  if (la.length * lb.length > LINE_BUDGET) return null;
  const ids = new Map<string, number>();
  const code = (line: string): string => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    // One UTF-16 unit per line, skipping the surrogate range so fast-diff sees plain characters.
    return String.fromCharCode(id < 0xd800 ? id : id + 0x800);
  };
  const ea = la.map(code).join('');
  const eb = lb.map(code).join('');
  if (ids.size > MAX_LINES) return null;
  const out: DiffPart[] = [];
  let ia = 0;
  let ib = 0;
  let del = '';
  let ins = '';
  let budget = CHAR_BUDGET;
  const flush = () => {
    if (del && ins && del.length * ins.length <= budget) {
      budget -= del.length * ins.length;
      for (const part of chars(del, ins)) push(out, part);
    } else {
      push(out, [-1, del]);
      push(out, [1, ins]);
    }
    del = '';
    ins = '';
  };
  for (const [op, run] of diff(ea, eb)) {
    if (op === 0) {
      flush();
      push(out, [0, la.slice(ia, ia + run.length).join('')]);
      ia += run.length;
      ib += run.length;
    } else if (op === -1) {
      del += la.slice(ia, ia + run.length).join('');
      ia += run.length;
    } else {
      ins += lb.slice(ib, ib + run.length).join('');
      ib += run.length;
    }
  }
  flush();
  return out;
}

/** Applies parts from boundedDiff to `a` (used by tests). */
export function applyParts(a: string, parts: DiffPart[]): string {
  let out = '';
  let pos = 0;
  for (const [op, text] of parts) {
    if (op === 0) {
      if (a.slice(pos, pos + text.length) !== text) throw new Error('kept text does not match');
      out += text;
      pos += text.length;
    } else if (op === -1) {
      if (a.slice(pos, pos + text.length) !== text) throw new Error('deleted text does not match');
      pos += text.length;
    } else out += text;
  }
  if (pos !== a.length) throw new Error('did not reach the end');
  return out;
}
