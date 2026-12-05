import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { joinRel, parentRel, safeAttachmentName, safeName, uniqueName } from './util.js';
import { relativeUrl } from './markdown.js';
import { writeFileAtomic } from './fsutil.js';

/**
 * Joplin's own storage format, as found in a copy of a Joplin sync folder (file system,
 * WebDAV, Nextcloud) or inside a .jex export: one `<id>.md` file per note, notebook, tag
 * and attachment, with the details in `key: value` lines at the end. DogEar turns that
 * into what it uses everywhere else: a folder per notebook and a file named after each
 * note's title. (Joplin's "Markdown + Front Matter" export is already in that shape.)
 */

export const JOPLIN_ITEM_RE = /^[0-9a-f]{32}\.md$/;
export const JEX_RE = /\.jex$/i;
/** Hidden folder in each person's notes folder: converted originals and the id map. */
export const IMPORT_DIR = '.joplin-import';

const NOTE = 1;
const FOLDER = 2;
const RESOURCE = 4;
const TAG = 5;
const NOTE_TAG = 6;

export interface JoplinItem {
  id: string;
  type: number;
  title: string;
  body: string;
  props: Record<string, string>;
  /** Absolute path of the item's file. */
  file: string;
}

/** Joplin's serialization: title, blank line, body, blank line, then `key: value` lines. */
export function parseJoplinItem(text: string): Omit<JoplinItem, 'file'> | null {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  let i = lines.length - 1;
  while (i >= 0 && lines[i].trim() === '') i--;
  const props: Record<string, string> = {};
  for (; i >= 0; i--) {
    const line = lines[i].trim();
    if (line === '') break;
    const p = line.indexOf(':');
    if (p <= 0) return null;
    props[line.slice(0, p).trim()] = line.slice(p + 1).trim();
  }
  const type = Number(props.type_);
  if (!/^[0-9a-f]{32}$/.test(props.id ?? '') || !Number.isInteger(type) || type <= 0) return null;
  const head = i >= 0 ? lines.slice(0, i) : [];
  return { id: props.id, type, title: head[0] ?? '', body: head.slice(2).join('\n'), props };
}

/** True for a file Joplin wrote: an `<id>.md` whose details name the same id. */
export async function isJoplinItemFile(abs: string): Promise<boolean> {
  const name = path.basename(abs);
  if (!JOPLIN_ITEM_RE.test(name)) return false;
  try {
    const item = parseJoplinItem(await fsp.readFile(abs, 'utf8'));
    return item?.id === name.slice(0, 32);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the id map

export interface ImportMap {
  folders: Record<string, string>;
  notes: Record<string, string>;
  resources: Record<string, string>;
  tags: Record<string, string>;
  /** Notes with links to items that hadn't arrived yet. */
  unresolved: string[];
}

function emptyMap(): ImportMap {
  return { folders: {}, notes: {}, resources: {}, tags: {}, unresolved: [] };
}

async function loadMap(root: string): Promise<ImportMap> {
  try {
    const m = JSON.parse(await fsp.readFile(path.join(root, IMPORT_DIR, 'map.json'), 'utf8')) as Partial<ImportMap>;
    return { ...emptyMap(), ...m };
  } catch {
    return emptyMap();
  }
}

async function saveMap(root: string, map: ImportMap): Promise<void> {
  await fsp.mkdir(path.join(root, IMPORT_DIR), { recursive: true });
  await writeFileAtomic(path.join(root, IMPORT_DIR, 'map.json'), JSON.stringify(map));
}

// ---------------------------------------------------------------- converting

export interface ImportStats {
  notes: number;
  notebooks: number;
  attachments: number;
  /** Encrypted with Joplin's end-to-end encryption: can't be read. */
  encrypted: number;
  /** In Joplin's trash. */
  trashed: number;
  /** Attachments whose data wasn't there. */
  missing: number;
  /** Already converted earlier. */
  repeated: number;
}

function emptyStats(): ImportStats {
  return { notes: 0, notebooks: 0, attachments: 0, encrypted: 0, trashed: 0, missing: 0, repeated: 0 };
}

function absOf(root: string, rel: string): string {
  return rel ? path.join(root, ...rel.split('/')) : root;
}

function time(v: string | undefined): number | null {
  if (!v) return null;
  const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The date style Joplin's own front matter export uses. */
function fmDate(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z');
}

function yamlValue(v: string): string {
  return /^[\p{L}\p{N}][\p{L}\p{N} _.,/()+-]*$/u.test(v) && !/\s$/.test(v) ? v : JSON.stringify(v);
}

const LINK_RE = /(\]\(\s*<?|\b(?:src|href)\s*=\s*["']?|^[ \t]*\[[^\]\n]+\]:[ \t]*<?):\/([0-9a-f]{32})(#[^\s)"'>]*)?/gim;

/** Turns Joplin's `:/id` links into relative links to the converted files. */
export function rewriteJoplinLinks(text: string, notePath: string, target: (id: string) => string | undefined): { text: string; unresolved: boolean } {
  let unresolved = false;
  const out = text.replace(LINK_RE, (m: string, pre: string, id: string, hash?: string) => {
    const to = target(id.toLowerCase());
    if (to === undefined) {
      unresolved = true;
      return m;
    }
    return pre + relativeUrl(notePath, to, hash ?? '');
  });
  return { text: out, unresolved };
}

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
  'text/plain': 'txt',
};

async function moveInto(src: string, destDir: string): Promise<void> {
  await fsp.mkdir(destDir, { recursive: true });
  const dest = path.join(destDir, path.basename(src));
  try {
    await fsp.rename(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    await fsp.cp(src, dest, { recursive: true });
    await fsp.rm(src, { recursive: true, force: true });
  }
}

/** Thrown when an attachment is still being copied in: try again later. */
class StillCopying extends Error {}

interface ConvertOptions {
  root: string;
  /** Where the notebooks go, relative to `root` ('' for the top). */
  targetRel: string;
  items: JoplinItem[];
  /** Absolute path of an attachment's data, if it's there. */
  resourceFile: (id: string) => string | undefined;
  map: ImportMap;
  /** Saves the id map, so a stopped conversion can pick up where it left off. */
  save: () => Promise<void>;
  /** Wait for attachments smaller than Joplin says they are (still being copied in). */
  checkSizes: boolean;
}

async function convert(o: ConvertOptions, stats: ImportStats): Promise<void> {
  const { root, map } = o;
  const usable: JoplinItem[] = [];
  for (const it of o.items) {
    // End-to-end encrypted, or a note locked with Joplin's note lock: the text can't be read.
    if (it.props.encryption_applied === '1' || (it.type === NOTE && it.props.is_locked === '1')) {
      if (it.type === NOTE) stats.encrypted++;
    } else if ((time(it.props.deleted_time) ?? 0) > 0) {
      if (it.type === NOTE) stats.trashed++;
    } else usable.push(it);
  }
  // Oldest first, so when two share a title the older one keeps the plain name.
  const created = (it: JoplinItem) => time(it.props.user_created_time) ?? time(it.props.created_time) ?? 0;
  usable.sort((a, b) => created(a) - created(b) || a.id.localeCompare(b.id));
  const ofType = (t: number) => usable.filter((it) => it.type === t);

  // Names handed out in this run, per folder, compared case-insensitively (SMB clients are).
  const claimed = new Map<string, Set<string>>();
  const claim = (dirRel: string, base: string, ext: string, avoidExisting: boolean): string => {
    let set = claimed.get(dirRel);
    if (!set) claimed.set(dirRel, (set = new Set()));
    const s = set;
    const name = uniqueName(base, ext, (c) => s.has(c.toLowerCase()) || (avoidExisting && fs.existsSync(path.join(absOf(root, dirRel), c))));
    s.add(name.toLowerCase());
    return name;
  };

  // Notebooks. A notebook whose name is already a folder joins it, so re-importing lands in the same place.
  const folders = new Map(ofType(FOLDER).map((f) => [f.id, f]));
  const folderPath = new Map<string, string>();
  const placeFolder = (id: string, seen: Set<string>): string => {
    const known = map.folders[id] ?? folderPath.get(id);
    if (known !== undefined) return known;
    const f = folders.get(id);
    if (!f || seen.has(id)) return o.targetRel;
    seen.add(id);
    const parent = f.props.parent_id ? placeFolder(f.props.parent_id, seen) : o.targetRel;
    const rel = joinRel(parent, claim(parent, safeName(f.title, 'Untitled notebook'), '', false));
    folderPath.set(id, rel);
    return rel;
  };
  for (const id of folders.keys()) placeFolder(id, new Set());
  for (const rel of folderPath.values()) await fsp.mkdir(absOf(root, rel), { recursive: true });
  for (const [id, rel] of folderPath) map.folders[id] = rel;
  stats.notebooks += folderPath.size;

  // Attachments, with their original names, in a _resources folder like Joplin's own export.
  const resDir = joinRel(o.targetRel, '_resources');
  for (const r of ofType(RESOURCE)) {
    if (map.resources[r.id]) continue;
    const src = r.props.encryption_blob_encrypted === '1' ? undefined : o.resourceFile(r.id);
    if (!src) {
      stats.missing++;
      continue;
    }
    const expected = Number(r.props.size);
    if (o.checkSizes && expected > 0 && fs.statSync(src).size < expected) throw new StillCopying(r.id);
    const ext = (r.props.file_extension || MIME_EXT[r.props.mime] || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10);
    let name = safeAttachmentName(r.props.filename || r.title || r.id);
    if (ext && !name.toLowerCase().endsWith(`.${ext}`)) name = `${name}.${ext}`;
    const dot = name.lastIndexOf('.');
    const chosen = claim(resDir, dot > 0 ? name.slice(0, dot) : name, dot > 0 ? name.slice(dot) : '', true);
    await fsp.mkdir(absOf(root, resDir), { recursive: true });
    const dest = path.join(absOf(root, resDir), chosen);
    await fsp.copyFile(src, dest);
    const t = time(r.props.updated_time);
    if (t) await fsp.utimes(dest, t / 1000, t / 1000).catch(() => undefined);
    map.resources[r.id] = joinRel(resDir, chosen);
    stats.attachments++;
  }

  // Tags.
  for (const t of ofType(TAG)) map.tags[t.id] = t.title;
  const noteTags = new Map<string, string[]>();
  for (const nt of ofType(NOTE_TAG)) {
    const title = map.tags[nt.props.tag_id];
    if (!title) continue;
    const list = noteTags.get(nt.props.note_id) ?? [];
    if (!list.includes(title)) list.push(title);
    noteTags.set(nt.props.note_id, list);
  }

  // Notes: decide every path first, so links between them can be rewritten.
  const notes = ofType(NOTE).filter((n) => {
    if (!map.notes[n.id]) return true;
    stats.repeated++;
    return false;
  });
  const notePath = new Map<string, string>();
  let conflicts: string | null = null;
  for (const n of notes) {
    let dir: string;
    if (n.props.is_conflict === '1') {
      conflicts ??= joinRel(o.targetRel, claim(o.targetRel, 'Conflicts', '', false));
      dir = conflicts;
    } else dir = n.props.parent_id ? placeFolder(n.props.parent_id, new Set()) : o.targetRel;
    notePath.set(n.id, joinRel(dir, claim(dir, safeName(n.title, 'Untitled'), '.md', true)));
  }
  if (conflicts) await fsp.mkdir(absOf(root, conflicts), { recursive: true });
  const target = (id: string) => notePath.get(id) ?? map.notes[id] ?? map.resources[id];

  const writeNote = async (n: JoplinItem) => {
    const rel = notePath.get(n.id)!;
    const made = created(n) || null;
    const updated = time(n.props.user_updated_time) ?? time(n.props.updated_time) ?? made;
    const fm: string[] = [];
    if (made) fm.push(`created: ${fmDate(made)}`);
    if (updated) fm.push(`updated: ${fmDate(updated)}`);
    const tags = [...(noteTags.get(n.id) ?? [])].sort();
    if (tags.length) fm.push('tags:', ...tags.map((t) => `  - ${yamlValue(t)}`));
    if (n.props.is_todo === '1') {
      fm.push(`completed?: ${(time(n.props.todo_completed) ?? 0) > 0 ? 'yes' : 'no'}`);
      const due = time(n.props.todo_due);
      if (due) fm.push(`due: ${fmDate(due)}`);
    }
    if (n.props.source_url) fm.push(`source: ${yamlValue(n.props.source_url)}`);
    if (n.props.author) fm.push(`author: ${yamlValue(n.props.author)}`);
    const { text: body, unresolved } = rewriteJoplinLinks(n.body, rel, target);
    const text = (fm.length ? `---\n${fm.join('\n')}\n---\n\n` : '') + body;
    const abs = absOf(root, rel);
    await writeFileAtomic(abs, text);
    if (updated) await fsp.utimes(abs, updated / 1000, updated / 1000).catch(() => undefined);
    map.notes[n.id] = rel;
    if (unresolved) map.unresolved.push(rel);
    stats.notes++;
  };
  // In parallel: each write is flushed to disk, and on a parity array one at a time is slow.
  for (let i = 0; i < notes.length; i += 32) {
    await Promise.all(notes.slice(i, i + 32).map(writeNote));
    if (i % 1024 === 1024 - 32) await o.save();
  }
}

/** Fixes links in notes converted earlier that pointed at items which have now arrived. */
async function resolveLeftovers(root: string, map: ImportMap): Promise<void> {
  const target = (id: string) => map.notes[id] ?? map.resources[id];
  const still: string[] = [];
  for (const rel of new Set(map.unresolved)) {
    const abs = absOf(root, rel);
    let text: string;
    let st: fs.Stats;
    try {
      [text, st] = await Promise.all([fsp.readFile(abs, 'utf8'), fsp.stat(abs)]);
    } catch {
      continue; // moved or deleted since
    }
    const fixed = rewriteJoplinLinks(text, rel, target);
    if (fixed.text !== text) {
      await writeFileAtomic(abs, fixed.text);
      await fsp.utimes(abs, st.atime, st.mtime).catch(() => undefined);
    }
    if (fixed.unresolved) still.push(rel);
  }
  map.unresolved = still;
}

async function readItems(dir: string): Promise<JoplinItem[]> {
  let names: string[];
  try {
    names = (await fsp.readdir(dir)).filter((n) => JOPLIN_ITEM_RE.test(n));
  } catch {
    return [];
  }
  const out: JoplinItem[] = [];
  for (let i = 0; i < names.length; i += 64) {
    const batch = await Promise.all(
      names.slice(i, i + 64).map(async (name) => {
        const file = path.join(dir, name);
        try {
          const item = parseJoplinItem(await fsp.readFile(file, 'utf8'));
          return item && item.id === name.slice(0, 32) ? { ...item, file } : null;
        } catch {
          return null;
        }
      }),
    );
    for (const it of batch) if (it) out.push(it);
  }
  return out;
}

/** Attachment data by id: `.resource/<id>` in sync folders, `resources/<id>.<ext>` in exports. */
async function resourceIndex(dir: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const sub of ['.resource', 'resources']) {
    let names: string[];
    try {
      names = await fsp.readdir(path.join(dir, sub));
    } catch {
      continue;
    }
    for (const name of names) {
      const m = /^([0-9a-f]{32})(\.[A-Za-z0-9]{1,10})?$/.exec(name);
      if (m && !found.has(m[1])) found.set(m[1], path.join(dir, sub, name));
    }
  }
  return found;
}

/** A `resources` folder that holds only Joplin attachment files (so it isn't a notebook of yours). */
async function isJoplinResourceDir(abs: string): Promise<boolean> {
  try {
    const names = await fsp.readdir(abs);
    return names.every((n) => /^[0-9a-f]{32}(\.[A-Za-z0-9]{1,10})?$/.test(n));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- .jex files

function cstr(buf: Buffer): string {
  const z = buf.indexOf(0);
  return buf.toString('utf8', 0, z < 0 ? buf.length : z);
}

function tarSize(buf: Buffer): number {
  if (buf[0] & 0x80) {
    let n = 0;
    for (let i = 1; i < buf.length; i++) n = n * 256 + buf[i];
    return n;
  }
  const s = buf.toString('ascii').replace(/\0.*$/s, '').trim();
  return s ? Number.parseInt(s, 8) : 0;
}

/**
 * Unpacks a .jex (a tar archive, sometimes gzipped) into `dest`, keeping only what Joplin
 * puts there: `<id>.md` items and `resources/<id>.<ext>` files. Anything else is skipped,
 * so a crafted archive can't write outside `dest`.
 */
export async function extractJex(file: string, dest: string): Promise<number> {
  await fsp.mkdir(path.join(dest, 'resources'), { recursive: true });
  let src = file;
  let tmp: string | null = null;
  const probe = await fsp.open(file, 'r');
  const magic = Buffer.alloc(2);
  await probe.read(magic, 0, 2, 0);
  await probe.close();
  if (magic[0] === 0x1f && magic[1] === 0x8b) {
    tmp = path.join(dest, '.unzipped.tar');
    await pipeline(fs.createReadStream(file), zlib.createGunzip(), fs.createWriteStream(tmp));
    src = tmp;
  }
  const fh = await fsp.open(src, 'r');
  const header = Buffer.alloc(512);
  const chunk = Buffer.alloc(1 << 20);
  let pos = 0;
  let count = 0;
  let longName: string | null = null;
  try {
    for (;;) {
      const { bytesRead } = await fh.read(header, 0, 512, pos);
      if (bytesRead < 512 || header.every((b) => b === 0)) break;
      pos += 512;
      const size = tarSize(header.subarray(124, 136));
      if (!Number.isSafeInteger(size) || size < 0) break;
      const type = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
      let name = cstr(header.subarray(0, 100));
      if (header.toString('latin1', 257, 262) === 'ustar') {
        const prefix = cstr(header.subarray(345, 500));
        if (prefix) name = `${prefix}/${name}`;
      }
      const dataPos = pos;
      pos += Math.ceil(size / 512) * 512;
      if (type === 'x' || type === 'L') {
        const buf = Buffer.alloc(Math.min(size, 65536));
        await fh.read(buf, 0, buf.length, dataPos);
        if (type === 'L') longName = cstr(buf);
        else longName = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(buf.toString('utf8'))?.[1] ?? longName;
        continue;
      }
      if (longName !== null) {
        name = longName;
        longName = null;
      }
      if (type !== '0' && type !== '7') continue;
      name = name.replace(/^\.\//, '');
      let out: string | null = null;
      if (JOPLIN_ITEM_RE.test(name)) out = path.join(dest, name);
      else {
        const m = /^resources\/([0-9a-f]{32}(?:\.[A-Za-z0-9]{1,10})?)$/.exec(name);
        if (m) out = path.join(dest, 'resources', m[1]);
      }
      if (!out) continue;
      const w = await fsp.open(out, 'w');
      try {
        for (let done = 0; done < size; ) {
          const n = Math.min(chunk.length, size - done);
          const { bytesRead: r } = await fh.read(chunk, 0, n, dataPos + done);
          if (r <= 0) break;
          await w.write(chunk, 0, r);
          done += r;
        }
      } finally {
        await w.close();
      }
      count++;
    }
  } finally {
    await fh.close();
    if (tmp) await fsp.rm(tmp, { force: true });
  }
  return count;
}

// ---------------------------------------------------------------- the whole job

export interface ImportResult {
  stats: ImportStats;
  /** Where the originals were put, relative to the person's folder. */
  archive: string;
  /** Item files that were moved away (relative to the person's folder). */
  consumed: string[];
  /** Some data was still being copied in; try again once it has settled. */
  waiting: boolean;
  /** Things the person should hear about, such as an export that couldn't be read. */
  problems: string[];
}

/** Changed in the last `quietMs`: probably still being copied in. */
function recentlyChanged(abs: string, quietMs: number): boolean {
  try {
    return Date.now() - fs.statSync(abs).mtimeMs < quietMs;
  } catch {
    return false;
  }
}

/**
 * Converts Joplin data found in a person's folder: folders holding `<id>.md` items (a copied
 * sync folder or an unpacked export) and .jex files. The notebooks are made where the data
 * was found. The original files are moved into `.joplin-import/<time>/`, never deleted.
 */
export async function importJoplin(root: string, dirs: string[], jexFiles: string[], opts: { quietMs: number }): Promise<ImportResult | null> {
  const map = await loadMap(root);
  const save = () => saveMap(root, map);
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  const archive = joinRel(IMPORT_DIR, stamp);
  const archiveAbs = absOf(root, archive);
  const result: ImportResult = { stats: emptyStats(), archive, consumed: [], waiting: false, problems: [] };
  let touched = false;
  try {
    for (const rel of jexFiles) {
      const abs = absOf(root, rel);
      if (recentlyChanged(abs, opts.quietMs)) {
        result.waiting = true;
        continue;
      }
      const unpacked = path.join(archiveAbs, path.basename(rel).replace(JEX_RE, '') || 'export');
      let items: JoplinItem[] = [];
      try {
        await extractJex(abs, unpacked);
        items = await readItems(unpacked);
      } catch (err) {
        result.problems.push(`couldn't read "${rel}" (${(err as Error).message})`);
      }
      touched = true;
      if (!items.length) {
        if (!result.problems.some((p) => p.includes(`"${rel}"`))) result.problems.push(`"${rel}" doesn't look like a Joplin export`);
        await moveInto(abs, path.join(archiveAbs, 'unreadable'));
        continue;
      }
      const files = await resourceIndex(unpacked);
      await convert({ root, targetRel: parentRel(rel), items, resourceFile: (id) => files.get(id), map, save, checkSizes: false }, result.stats);
      await moveInto(abs, archiveAbs);
    }
    for (const rel of dirs) {
      const abs = absOf(root, rel);
      if ([abs, path.join(abs, '.resource'), path.join(abs, 'resources')].some((d) => recentlyChanged(d, opts.quietMs))) {
        result.waiting = true;
        continue;
      }
      const items = await readItems(abs);
      if (!items.length) continue;
      const files = await resourceIndex(abs);
      touched = true;
      try {
        await convert({ root, targetRel: rel, items, resourceFile: (id) => files.get(id), map, save, checkSizes: true }, result.stats);
      } catch (err) {
        if (!(err instanceof StillCopying)) throw err;
        result.waiting = true;
        continue;
      }
      // Keep the originals, out of sight.
      const keep = path.join(archiveAbs, rel ? rel.split('/').join(path.sep) : 'top');
      for (const it of items) {
        await moveInto(it.file, keep);
        result.consumed.push(joinRel(rel, path.basename(it.file)));
      }
      if (fs.existsSync(path.join(abs, '.resource'))) await moveInto(path.join(abs, '.resource'), keep);
      if (await isJoplinResourceDir(path.join(abs, 'resources'))) await moveInto(path.join(abs, 'resources'), keep);
      // The rest of a Joplin sync folder.
      if (fs.existsSync(path.join(abs, '.sync')) || fs.existsSync(path.join(abs, 'info.json'))) {
        for (const extra of ['.sync', '.lock', 'locks', 'temp', 'info.json']) {
          if (fs.existsSync(path.join(abs, extra))) await moveInto(path.join(abs, extra), keep);
        }
      }
    }
    if (touched) await resolveLeftovers(root, map);
  } finally {
    if (touched) await save();
  }
  return touched || result.waiting ? result : null;
}
