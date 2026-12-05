import { findMath, texToPlain } from '../../shared/math.js';
import path from 'node:path';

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

/** Ranges of fenced code blocks and inline code spans, which never hold tags or links. */
export function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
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
      ranges.push([open.start, m.index + m[0].length]);
      open = null;
    }
  }
  if (open) ranges.push([open.start, text.length]);
  // Inline code outside fences.
  const inline = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g;
  while ((m = inline.exec(text))) {
    const s = m.index;
    if (!ranges.some(([a, b]) => s >= a && s < b)) ranges.push([s, s + m[0].length]);
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

/** Code and math: places where `#words` aren't tags and brackets aren't links. */
export function skipRanges(text: string): Array<[number, number]> {
  const code = codeRanges(text);
  const math = findMath(text, code).map((m): [number, number] => [m.from, m.to]);
  return [...code, ...math].sort((a, b) => a[0] - b[0]);
}

function inRanges(pos: number, ranges: Array<[number, number]>): boolean {
  for (const [a, b] of ranges) {
    if (pos < a) return false;
    if (pos < b) return true;
  }
  return false;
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
const MD_LINK_RE = /(!?)\[((?:\\.|[^\]\\])*)\]\(\s*(<[^>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
const WIKI_RE = /(!?)\[\[([^\[\]\n|#]+)(#[^\[\]\n|]*)?(\|[^\[\]\n]*)?\]\]/g;

export interface LinkRef {
  kind: 'wiki' | 'md';
  image: boolean;
  target: string; // url for md links, title for wiki links
  start: number;
  end: number;
}

export function findLinks(text: string, ranges = skipRanges(text)): LinkRef[] {
  const out: LinkRef[] = [];
  const { bodyStart } = splitFrontMatter(text);
  let m: RegExpExecArray | null;
  MD_LINK_RE.lastIndex = bodyStart;
  while ((m = MD_LINK_RE.exec(text))) {
    if (inRanges(m.index, ranges)) continue;
    let url = m[3];
    if (url.startsWith('<')) url = url.slice(1, -1);
    out.push({ kind: 'md', image: m[1] === '!', target: url, start: m.index, end: m.index + m[0].length });
  }
  WIKI_RE.lastIndex = bodyStart;
  while ((m = WIKI_RE.exec(text))) {
    if (inRanges(m.index, ranges)) continue;
    out.push({ kind: 'wiki', image: m[1] === '!', target: m[2].trim(), start: m.index, end: m.index + m[0].length });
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
    const src = text.slice(l.start, l.end);
    let replaced: string | null = null;
    if (l.kind === 'md') {
      const next = mapUrl(l.target, l.image);
      if (next !== null && next !== l.target) {
        MD_LINK_RE.lastIndex = 0;
        replaced = src.replace(MD_LINK_RE, (_all, bang, label, _dest, title) => {
          const dest = /[\s<>]/.test(next) ? `<${next}>` : next;
          return `${bang}[${label}](${dest}${title ?? ''})`;
        });
      }
    } else if (mapWiki) {
      const next = mapWiki(l.target);
      if (next !== null && next !== l.target) {
        WIKI_RE.lastIndex = 0;
        replaced = src.replace(WIKI_RE, (_all, bang, _t, heading, alias) => `${bang}[[${next}${heading ?? ''}${alias ?? ''}]]`);
      }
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

export function makeExcerpt(text: string, title: string, max = 180): string {
  const { bodyStart } = splitFrontMatter(text);
  // Math reads as plain text: "$$ {47 \over C_f \sqrt{Mp}} $$" → "47 / C_f √Mp".
  let s = text.slice(bodyStart);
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
    .replace(/!\[\[[^\]]*\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[([^\]|]*)\|?([^\]]*)\]\]/g, (_a, t, alias) => alias || t)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/(^|\s)(#{1,6}|>|[-*+]|\d+[.)])\s+/g, ' ')
    .replace(/\[[ xX]\]\s/g, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > max) s = `${s.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
  return s;
}
