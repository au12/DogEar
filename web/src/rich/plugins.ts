import { Plugin, type Transaction } from 'prosemirror-state';
import { canJoin } from 'prosemirror-transform';
import type { Mark, Node as PMNode } from 'prosemirror-model';
import { tokenizer } from './markdown';
import { schema } from './schema';

/**
 * Small plugins that keep the editor's document the same as what its Markdown says, so what
 * you see is what's saved, and what's saved looks the same when the note is opened again.
 */

export const REMOTE = 'remote-markdown';

const fromRemote = (trs: readonly Transaction[]) => trs.some((t) => t.getMeta(REMOTE));

/** The ranges of the new document that the transactions changed. */
export function changedRanges(trs: readonly Transaction[]): Array<[number, number]> {
  let ranges: Array<[number, number]> = [];
  for (const tr of trs) {
    if (!tr.docChanged) continue;
    ranges = ranges.map(([a, b]) => [tr.mapping.map(a, -1), tr.mapping.map(b, 1)]);
    const maps = tr.mapping.maps;
    maps.forEach((map, i) => {
      map.forEach((_os, _oe, ns, ne) => {
        let a = ns;
        let b = ne;
        for (let j = i + 1; j < maps.length; j++) {
          a = maps[j].map(a, -1);
          b = maps[j].map(b, 1);
        }
        ranges.push([a, b]);
      });
    });
  }
  return ranges;
}

// ---------------------------------------------------------------- lists

function mergeable(a: PMNode, b: PMNode): boolean {
  const N = schema.nodes;
  if (a.type === N.bullet_list && b.type === N.bullet_list) return a.attrs.bullet === b.attrs.bullet;
  if (a.type === N.ordered_list && b.type === N.ordered_list) return a.attrs.delim === b.attrs.delim;
  return false;
}

/**
 * Two lists next to each other are one list in Markdown ("- a" then "- b"), so they're one
 * list in the editor too: making a paragraph after a list into a list item extends that list.
 */
export function joinLists(): Plugin {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.docChanged) || fromRemote(trs)) return null;
      const joins: number[] = [];
      const visit = (node: PMNode, start: number) => {
        let prev: PMNode | null = null;
        node.forEach((child, off) => {
          if (prev && mergeable(prev, child)) joins.push(start + off);
          prev = child;
          if (!child.isTextblock && !child.isAtom && child.childCount) visit(child, start + off + 1);
        });
      };
      visit(state.doc, 0);
      if (!joins.length) return null;
      const tr = state.tr;
      for (const pos of joins.sort((a, b) => b - a)) if (canJoin(tr.doc, pos)) tr.join(pos);
      return tr.docChanged ? tr : null;
    },
  });
}

// ---------------------------------------------------------------- links

interface Found {
  from: number;
  to: number;
  href: string;
}

/** Addresses in a piece of text, as the Markdown reader will link them. */
export function findLinks(text: string): Found[] {
  const linkify = tokenizer.linkify;
  if (!linkify.test(text)) return [];
  const out: Found[] = [];
  for (const m of linkify.match(text) ?? []) {
    // Written out, a backslash before "//" escapes it, and markdown-it doesn't see a link there.
    if (m.schema === '//' && text[m.index - 1] === '\\') continue;
    // Like markdown-it, a link doesn't end in "*" (that's emphasis).
    const trail = /\*+$/.exec(m.raw)?.[0].length ?? 0;
    if (trail && m.raw.length - trail <= (m.schema || '').length) continue;
    const href = tokenizer.normalizeLink(trail ? m.url.slice(0, -trail) : m.url);
    if (tokenizer.validateLink(href)) out.push({ from: m.index, to: m.lastIndex - trail, href });
  }
  return out;
}

const isAuto = (m: Mark) => m.type === schema.marks.link && m.attrs.auto === 'linkify';
const blocksAuto = (m: Mark) => m.type === schema.marks.code || (m.type === schema.marks.link && m.attrs.auto !== 'linkify');

function sameMarks(a: readonly Mark[], b: readonly Mark[]): boolean {
  return a.length === b.length && a.every((m, i) => m.eq(b[i]));
}

function relink(tr: Transaction, block: PMNode, start: number, changed: Array<[number, number]>): void {
  const link = schema.marks.link;
  const kids: Array<{ node: PMNode; pos: number }> = [];
  block.forEach((node, off) => kids.push({ node, pos: start + off }));
  const touches = (a: number, b: number) => changed.some(([x, y]) => x <= b && y >= a);
  for (let i = 0; i < kids.length; ) {
    const first = kids[i].node;
    if (!first.isText || first.marks.some(blocksAuto)) {
      i++;
      continue;
    }
    // One run of text as the Markdown reader sees it: same marks (auto links aside).
    const base = first.marks.filter((m) => !isAuto(m));
    let j = i;
    let text = '';
    const have: Found[] = [];
    while (j < kids.length) {
      const n = kids[j].node;
      if (!n.isText || n.marks.some(blocksAuto) || !sameMarks(n.marks.filter((m) => !isAuto(m)), base)) break;
      const at = text.length;
      text += n.text ?? '';
      const auto = n.marks.find(isAuto);
      if (auto) {
        const last = have[have.length - 1];
        if (last && last.to === at && last.href === auto.attrs.href) last.to = text.length;
        else have.push({ from: at, to: text.length, href: String(auto.attrs.href) });
      }
      j++;
    }
    const from = kids[i].pos;
    i = j;
    if (!touches(from, from + text.length)) continue;
    const want = findLinks(text);
    const same = (a: Found, b: Found) => a.from === b.from && a.to === b.to && a.href === b.href;
    // Only links where the text changed are updated: a link someone removed stays removed.
    for (const h of have) {
      if (!want.some((w) => same(w, h)) && touches(from + h.from, from + h.to)) tr.removeMark(from + h.from, from + h.to, link);
    }
    for (const w of want) {
      if (have.some((h) => same(w, h)) || !touches(from + w.from, from + w.to)) continue;
      tr.removeMark(from + w.from, from + w.to, link);
      tr.addMark(from + w.from, from + w.to, link.create({ href: w.href, auto: 'linkify' }));
    }
  }
}

/** Web addresses become links as you type them, as they will when the note is read back. */
export function autoLinks(): Plugin {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.docChanged) || fromRemote(trs)) return null;
      const changed = changedRanges(trs);
      if (!changed.length) return null;
      const tr = state.tr;
      const seen = new Set<number>();
      const size = state.doc.content.size;
      for (const [a, b] of changed) {
        state.doc.nodesBetween(Math.max(0, a - 1), Math.min(size, b + 1), (node, pos) => {
          if (!node.isTextblock) return true;
          if (!seen.has(pos) && !node.type.spec.code) {
            seen.add(pos);
            relink(tr, node, pos + 1, changed);
          }
          return false;
        });
      }
      return tr.docChanged ? tr : null;
    },
  });
}

// ---------------------------------------------------------------- tidying

/**
 * A heading is one line in Markdown: a line break that gets into one (pasted, or joined from
 * a code block) becomes a space. In other text a newline character becomes a line break.
 */
export function tidy(): Plugin {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.docChanged) || fromRemote(trs)) return null;
      const tr = state.tr;
      const size = state.doc.content.size;
      const fixes: Array<{ at: number; len: number; heading: boolean; text?: string }> = [];
      const seen = new Set<number>();
      for (const [a, b] of changedRanges(trs)) {
        state.doc.nodesBetween(Math.max(0, a - 1), Math.min(size, b + 1), (node, pos) => {
          if (!node.isTextblock) return true;
          if (seen.has(pos) || node.type.spec.code) return false;
          seen.add(pos);
          const heading = node.type === schema.nodes.heading;
          node.forEach((child, off) => {
            const at = pos + 1 + off;
            // Code is text: a formula, picture or note link can't be inside `code`.
            if (!child.isText && schema.marks.code.isInSet(child.marks)) tr.removeMark(at, at + child.nodeSize, schema.marks.code);
            if (heading && child.type === schema.nodes.hard_break) fixes.push({ at, len: 1, heading });
            else if (child.isText && /[\r\n]/.test(child.text ?? '')) {
              const text = child.text ?? '';
              for (let i = 0; i < text.length; i++) {
                if (text[i] === '\n' || text[i] === '\r') {
                  const len = text[i] === '\r' && text[i + 1] === '\n' ? 2 : 1;
                  fixes.push({ at: at + i, len, heading });
                  i += len - 1;
                }
              }
            }
          });
          return false;
        });
      }
      // Front matter is the note's header: it stays at the top.
      let fmAt = -1;
      state.doc.forEach((n, off, i) => {
        if (i > 0 && n.type === schema.nodes.front_matter && fmAt < 0) fmAt = off;
      });
      if (fmAt >= 0) {
        const fm = state.doc.nodeAt(fmAt)!;
        tr.delete(fmAt, fmAt + fm.nodeSize).insert(0, fm);
        return tr;
      }
      for (const f of fixes.sort((x, y) => y.at - x.at)) {
        const marks = state.doc.resolve(f.at).marks();
        tr.replaceWith(f.at, f.at + f.len, f.heading ? schema.text(' ', marks) : schema.nodes.hard_break.create({ markup: '\n' }));
      }
      return tr.docChanged ? tr : null;
    },
  });
}
