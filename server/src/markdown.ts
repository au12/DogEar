import { findMath, insideRanges, mergeRanges, texToPlain } from '../../shared/math.js';
import path from 'node:path';
import { isAssetDirName } from './fsutil.js';

/** Front matter at the very start of a note: `---` … `---` (or `...`). */
export function splitFrontMatter(text: string): { fm: string | null; bodyStart: number } {
  if (!text.startsWith('---')) return { fm: null, bodyStart: 0 };
  const firstNl = text.indexOf('\n');
  if (firstNl < 0 || text.slice(0, firstNl).trim() !== '---') return { fm: null, bodyStart: 0 };
  const re = /^(---|\.\.\.)[ \t]*$/gm;
  re.lastIndex = firstNl + 1;
  const m = re.exec(text);
  if (!m) return { fm: null, bodyStart: 0 };
  const end = m.index + m[0].length;
  const bodyStart = text[end] === '\r' ? end + 2 : text[end] === '\n' ? end + 1 : end;
  return { fm: text.slice(firstNl + 1, m.index), bodyStart };
}

function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
}

export function frontMatterTags(fm: string | null): string[] {
  if (!fm) return [];
  const lines = fm.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(tags|keywords)\s*:\s*(.*)$/i.exec(lines[i]);
    if (!m) continue;
    const rest = m[2].trim();
    if (rest.startsWith('[')) {
      rest
        .replace(/^\[|\]$/g, '')
        .split(',')
        .forEach((t) => out.push(unquote(t)));
    } else if (rest) {
      rest.split(',').forEach((t) => out.push(unquote(t)));
    } else {
      for (let j = i + 1; j < lines.length; j++) {
        const li = /^\s*-\s+(.*)$/.exec(lines[j]);
        if (!li) break;
        out.push(unquote(li[1]));
      }
    }
  }
  return out.map(normalizeTag).filter(Boolean);
}

export function frontMatterDate(fm: string | null, key: string): number | null {
  if (!fm) return null;
  const m = new RegExp(`^${key}\\s*:\\s*(.+)$`, 'im').exec(fm);
  if (!m) return null;
  const t = Date.parse(unquote(m[1]).replace(/^(\d{4}-\d\d-\d\d) (\d)/, '$1T$2'));
  return Number.isFinite(t) ? t : null;
}

export function normalizeTag(t: string): string {
  return t
    .trim()
    .replace(/^#/, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .slice(0, 64);
}

/**
 * Ranges of fenced code blocks and inline code spans, which never hold tags or links, sorted
 * and not overlapping.
 *
 * Everything in this file that reads a whole note takes time in proportion to the note's
 * length, whatever is in it. It all runs on the server each time a note is saved, and the
 * server does one thing at a time: a note of a hundred thousand backticks or brackets used to
 * hold everyone up for several seconds. (server/test/slow-text.test.ts keeps it that way.)
 */
export function codeRanges(text: string): Array<[number, number]> {
  const fences: Array<[number, number]> = [];
  const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/gm;
  let m: RegExpExecArray | null;
  let open: { start: number; marker: string } | null = null;
  while ((m = fence.exec(text))) {
    const marker = m[1];
    const rest = m[2];
    if (!open) {
      // A backtick fence's info string may not contain backticks (that's inline code).
      if (marker[0] === '`' && rest.includes('`')) continue;
      open = { start: m.index, marker };
    } else if (marker[0] === open.marker[0] && marker.length >= open.marker.length && rest.trim() === '') {
      fences.push([open.start, m.index + m[0].length]);
      open = null;
    }
  }
  if (open) fences.push([open.start, text.length]);

  // Inline code, as CommonMark has it: a run of backticks, closed by the next run of the same
  // length in the same paragraph (not past a blank line or a fenced block).
  const runs: Array<{ pos: number; len: number; part: number }> = [];
  const blank = /\n[ \t\r]*\n/g;
  let nextBlank = blank.exec(text)?.index ?? -1;
  let part = 0;
  let f = 0;
  for (let i = text.indexOf('`'); i >= 0; ) {
    while (f < fences.length && fences[f][1] <= i) {
      f++;
      part++;
    }
    if (f < fences.length && i >= fences[f][0]) {
      i = text.indexOf('`', fences[f][1]);
      continue;
    }
    while (nextBlank !== -1 && nextBlank < i) {
      part++;
      nextBlank = blank.exec(text)?.index ?? -1;
    }
    let j = i + 1;
    while (text.charCodeAt(j) === 96) j++;
    runs.push({ pos: i, len: j - i, part });
    i = text.indexOf('`', j);
  }
  // For each run, the next run of the same length in its paragraph.
  const closer = new Int32Array(runs.length).fill(-1);
  const seen = new Map<number, number>();
  for (let k = runs.length - 1; k >= 0; k--) {
    if (k < runs.length - 1 && runs[k + 1].part !== runs[k].part) seen.clear();
    closer[k] = seen.get(runs[k].len) ?? -1;
    seen.set(runs[k].len, k);
  }
  const ranges = fences;
  for (let k = 0; k < runs.length; k++) {
    const c = closer[k];
    if (c === -1) continue;
    ranges.push([runs[k].pos, runs[c].pos + runs[c].len]);
    k = c;
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

/** Code and math: places where `#words` aren't tags and brackets aren't links. Sorted, not overlapping. */
export function skipRanges(text: string): Array<[number, number]> {
  const code = codeRanges(text);
  const math = findMath(text, code).map((m): [number, number] => [m.from, m.to]);
  return mergeRanges([...code, ...math]);
}

/** `ranges` as skipRanges gives them: sorted, not overlapping. */
function inRanges(pos: number, ranges: Array<[number, number]>): boolean {
  return insideRanges(pos, ranges);
}

const TAG_RE = /(^|[\s(,;])#([\p{L}][\p{L}\p{N}_\-/]*)/gu;

export function inlineTags(text: string, ranges = skipRanges(text)): string[] {
  const { bodyStart } = splitFrontMatter(text);
  const out = new Set<string>();
  TAG_RE.lastIndex = bodyStart;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(text))) {
    const pos = m.index + m[1].length;
    if (inRanges(pos, ranges)) continue;
    const tag = normalizeTag(m[2].replace(/[/-]+$/, ''));
    if (tag) out.add(tag);
  }
  return [...out];
}

export function allTags(text: string): string[] {
  const { fm } = splitFrontMatter(text);
  return [...new Set([...frontMatterTags(fm), ...inlineTags(text)])].slice(0, 100);
}

// [text](url "title") and ![alt](url). Destination may be <wrapped in angle brackets>.
// Written so that reading a note never takes more than a pass or two over it: the link text
// can't hold an unescaped "[", a <destination> can't hold "<" (both as in CommonMark), and the
// space after "(" is taken whole. It's tried only where an unescaped "[" is (see mdLinks).
const MD_LINK_AT = /(!?)\[((?:\\.|[^\]\[\\])*)\]\((?=(\s*))\3(<[^<>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/y;
const WIKI_RE = /(!?)\[\[([^\[\]\n|#]+)(#[^\[\]\n|]*)?(\|[^\[\]\n]*)?\]\]/g;

export interface LinkRef {
  kind: 'wiki' | 'md';
  image: boolean;
  target: string; // url for md links, title for wiki links
  start: number;
  end: number;
  /** The rest of the link as written, for writing it back with a new target. */
  label?: string;
  title?: string;
  heading?: string;
  alias?: string;
}

const BACKSLASH = 92;

/** Whether the character at `pos` is escaped: an odd number of backslashes before it. */
function escaped(text: string, pos: number, from: number): boolean {
  let n = 0;
  for (let k = pos - 1; k >= from && text.charCodeAt(k) === BACKSLASH; k--) n++;
  return n % 2 === 1;
}

/** Calls `visit` for each Markdown link or image from `from` on, in order. */
function mdLinks(text: string, from: number, visit: (m: RegExpExecArray) => void): void {
  for (let i = text.indexOf('[', from); i >= 0; i = text.indexOf('[', i + 1)) {
    if (escaped(text, i, from)) continue; // "\[" is a bracket, not a link
    const image = i > from && text.charCodeAt(i - 1) === 33 /* ! */ && !escaped(text, i - 1, from);
    MD_LINK_AT.lastIndex = image ? i - 1 : i;
    const m = MD_LINK_AT.exec(text);
    if (!m) continue;
    visit(m);
    i = m.index + m[0].length - 1;
  }
}

export function findLinks(text: string, ranges = skipRanges(text)): LinkRef[] {
  const out: LinkRef[] = [];
  const { bodyStart } = splitFrontMatter(text);
  mdLinks(text, bodyStart, (m) => {
    if (inRanges(m.index, ranges)) return;
    let url = m[4];
    if (url.startsWith('<')) url = url.slice(1, -1);
    out.push({ kind: 'md', image: m[1] === '!', target: url, start: m.index, end: m.index + m[0].length, label: m[2], title: m[5] });
  });
  let m: RegExpExecArray | null;
  WIKI_RE.lastIndex = bodyStart;
  while ((m = WIKI_RE.exec(text))) {
    if (inRanges(m.index, ranges)) continue;
    out.push({ kind: 'wiki', image: m[1] === '!', target: m[2].trim(), start: m.index, end: m.index + m[0].length, heading: m[3], alias: m[4] });
  }
  return out.sort((a, b) => a.start - b.start);
}

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

export function isRelativeUrl(url: string): boolean {
  return !!url && !SCHEME_RE.test(url) && !url.startsWith('/') && !url.startsWith('#') && !url.startsWith('?');
}

function splitUrlSuffix(url: string): { pathPart: string; suffix: string } {
  const i = url.search(/[?#]/);
  return i < 0 ? { pathPart: url, suffix: '' } : { pathPart: url.slice(0, i), suffix: url.slice(i) };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Resolves a relative link in the note at `notePath` to a space-relative path, or null if it escapes. */
export function resolveRelative(notePath: string, url: string): string | null {
  if (!isRelativeUrl(url)) return null;
  const { pathPart } = splitUrlSuffix(url);
  if (!pathPart) return null;
  const dir = path.posix.dirname(notePath);
  const joined = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, safeDecode(pathPart)));
  if (joined.startsWith('..') || joined.startsWith('/') || joined === '.') return null;
  return joined;
}

function encodeSegment(seg: string): string {
  return seg.replace(/[%\s()<>#?[\]\\^`{|}"]/g, (c) => encodeURIComponent(c));
}

/** Relative URL from the note at `fromNotePath` to space-relative `targetPath`. */
export function relativeUrl(fromNotePath: string, targetPath: string, suffix = ''): string {
  const dir = path.posix.dirname(fromNotePath);
  let rel = path.posix.relative(dir === '.' ? '' : dir, targetPath);
  if (!rel) rel = path.posix.basename(targetPath);
  return rel.split('/').map(encodeSegment).join('/') + suffix;
}

/**
 * Rewrites the destinations of markdown links/images and wiki-link targets.
 * Return null from a mapper to keep a link unchanged.
 */
export function rewriteLinks(
  text: string,
  mapUrl: (url: string, image: boolean) => string | null,
  mapWiki?: (title: string) => string | null,
): string {
  const links = findLinks(text);
  if (!links.length) return text;
  let out = '';
  let last = 0;
  for (const l of links) {
    // A link inside another's text (an image in a link) was already written with it.
    if (l.start < last) continue;
    let replaced: string | null = null;
    if (l.kind === 'md') {
      const next = mapUrl(l.target, l.image);
      if (next !== null && next !== l.target) {
        const dest = /[\s<>]/.test(next) ? `<${next}>` : next;
        replaced = `${l.image ? '!' : ''}[${l.label ?? ''}](${dest}${l.title ?? ''})`;
      }
    } else if (mapWiki) {
      const next = mapWiki(l.target);
      if (next !== null && next !== l.target) replaced = `${l.image ? '!' : ''}[[${next}${l.heading ?? ''}${l.alias ?? ''}]]`;
    }
    if (replaced !== null) {
      out += text.slice(last, l.start) + replaced;
      last = l.end;
    }
  }
  return last === 0 ? text : out + text.slice(last);
}

/** Moves every relative link of a note from `oldPath` to `newPath`, keeping targets the same. */
export function rebaseRelativeLinks(text: string, oldPath: string, newPath: string, mapTarget?: (p: string) => string): string {
  return rewriteLinks(text, (url) => {
    const target = resolveRelative(oldPath, url);
    if (target === null) return null;
    const { suffix } = splitUrlSuffix(url);
    const finalTarget = mapTarget ? mapTarget(target) : target;
    return relativeUrl(newPath, finalTarget, suffix);
  });
}

export function linkTargets(text: string, notePath: string): { wiki: string[]; paths: string[] } {
  const wiki = new Set<string>();
  const paths = new Set<string>();
  for (const l of findLinks(text)) {
    if (l.kind === 'wiki') wiki.add(l.target.toLowerCase().normalize('NFC'));
    else {
      const p = resolveRelative(notePath, l.target);
      if (p) paths.add(p);
    }
  }
  return { wiki: [...wiki].slice(0, 500), paths: [...paths].slice(0, 500) };
}

const HTML_TAG_RE = /<(?:img|a|source|video|audio|embed|object)\s[^<>]*/gi;
const HTML_URL_RE = /\s(?:src|href|data|poster)[ \t]*=[ \t]*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/gi;
const LINK_DEF_RE = /^ {0,3}\[[^[\]\n]+\]:[ \t]*(<[^<>\n]*>|[^\s<]\S*)/gm;
const FILE_ADDRESS_RE = /\/api\/files\/(\d{1,12})\/([^\s"'<>)\]]+)/g;

/**
 * Every file a note points at, for the apps to keep for offline: Markdown links and pictures,
 * link definitions, HTML (`<img src>`, which Joplin writes for resized pictures) and addresses on
 * this server. Wider than linkTargets on purpose, and says nothing about access: the caller
 * checks that with fileAccess, and that the file exists.
 */
export function fileTargets(text: string, spaceId: number, notePath: string): Array<{ spaceId: number; path: string }> {
  const out = new Map<string, { spaceId: number; path: string }>();
  const add = (space: number, p: string) => {
    // A linked note is synced as a note; a Markdown file that was attached is a file.
    if (/\.md$/i.test(p) && !p.split('/').slice(0, -1).some(isAssetDirName)) return;
    out.set(`${space}/${p}`, { spaceId: space, path: p });
  };
  const relative = (url: string) => {
    const p = resolveRelative(notePath, url);
    if (p) add(spaceId, p);
  };
  for (const l of findLinks(text)) if (l.kind === 'md') relative(l.target);
  for (const m of text.matchAll(LINK_DEF_RE)) relative(m[1].startsWith('<') ? m[1].slice(1, -1) : m[1]);
  for (const tag of text.matchAll(HTML_TAG_RE)) {
    for (const m of tag[0].matchAll(HTML_URL_RE)) relative((m[1] ?? m[2] ?? m[3]).replace(/&amp;/g, '&'));
  }
  for (const m of text.matchAll(FILE_ADDRESS_RE)) {
    const p = path.posix.normalize(safeDecode(splitUrlSuffix(m[2]).pathPart));
    if (p !== '.' && !p.startsWith('..') && !p.startsWith('/')) add(Number(m[1]), p);
  }
  return [...out.values()];
}

/** How much of a note makeExcerpt reads to find its couple of lines. */
const EXCERPT_SOURCE_CHARS = 4000;

export function makeExcerpt(text: string, title: string, max = 180): string {
  const { bodyStart } = splitFrontMatter(text);
  // Math reads as plain text: "$$ {47 \over C_f \sqrt{Mp}} $$" → "47 / C_f √Mp".
  // Only the start of the note is read: a preview is a line or two.
  let s = text.slice(bodyStart, bodyStart + EXCERPT_SOURCE_CHARS);
  const math = findMath(s, codeRanges(s));
  for (let i = math.length - 1; i >= 0; i--) {
    const m = math[i];
    s = `${s.slice(0, m.from)}${m.display ? '\n' : ''}${texToPlain(m.tex)}${m.display ? '\n' : ''}${s.slice(m.to)}`;
  }
  const lines = s.split(/\r?\n/);
  // Skip a leading H1 that repeats the title.
  const firstIdx = lines.findIndex((l) => l.trim() !== '');
  if (firstIdx >= 0) {
    const h = /^#\s+(.*)$/.exec(lines[firstIdx].trim());
    if (h && h[1].trim().toLowerCase() === title.trim().toLowerCase()) lines.splice(firstIdx, 1);
  }
  s = lines
    .filter((l) => !/^\s*(```|~~~)/.test(l) && !/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(l))
    .join(' ')
    // No bracket inside a bracket: with one, a run of "[" took minutes (the parts of a pattern
    // that can match the same brackets try every way of sharing them).
    .replace(/!\[\[[^[\]]*\]\]/g, ' ')
    .replace(/!\[[^[\]]*\]\([^()]*\)/g, ' ')
    .replace(/\[\[([^[\]|]*)(?:\|([^[\]]*))?\]\]/g, (_a, t, alias) => alias || t)
    .replace(/\[([^[\]]*)\]\([^()]*\)/g, '$1')
    .replace(/<[^<>]+>/g, ' ')
    .replace(/(^|\s)(#{1,6}|>|[-*+]|\d+[.)])\s+/g, ' ')
    .replace(/\[[ xX]\]\s/g, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > max) s = `${s.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
  return s;
}
