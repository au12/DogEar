import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { splitRel } from './util.js';

export const ATTACHMENT_DIRS = new Set(['_attachments', '_resources']);
export const ATTACHMENTS_DIR = '_attachments';
export const TRASH_DIR = '.trash';

/** Names never shown as notebooks or notes: hidden, system junk, temp files, asset folders. */
export function isIgnoredName(name: string): boolean {
  if (!name) return true;
  const c = name[0];
  if (c === '.' || c === '@' || c === '#' || c === '~') return true;
  if (name.startsWith('~$')) return true;
  if (name === 'Thumbs.db' || name === 'desktop.ini' || name === '$RECYCLE.BIN') return true;
  return false;
}

export function isAssetDirName(name: string): boolean {
  return ATTACHMENT_DIRS.has(name.toLowerCase());
}

export function isNoteFile(name: string): boolean {
  return !isIgnoredName(name) && /\.md$/i.test(name);
}

/** Absolute path for a space-relative path, guaranteed to stay inside the space root. */
export function resolveIn(root: string, rel: string): string {
  const parts = splitRel(rel);
  if (!parts) throw new Error(`unsafe path: ${JSON.stringify(rel)}`);
  const abs = path.resolve(root, ...parts);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('path escapes root');
  return abs;
}

/** Changes when a file does. The apps compare it with the copy they keep. */
export function fileEtag(st: { size: number; mtimeMs: number }): string {
  return `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
}

let umask = 0o002;
export function setUmask(m: number): void {
  umask = m;
}

export async function writeFileAtomic(target: string, data: string | Buffer): Promise<void> {
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.${crypto.randomBytes(5).toString('hex')}.tmp`);
  let mode = 0o666 & ~umask;
  try {
    mode = (await fsp.stat(target)).mode & 0o777;
  } catch {
    /* new file */
  }
  const fh = await fsp.open(tmp, 'w', mode);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await fsp.rename(tmp, target);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}

export async function readText(abs: string): Promise<string | null> {
  try {
    const buf = await fsp.readFile(abs);
    let s = buf.toString('utf8');
    if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
    return s;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function exists(abs: string): Promise<boolean> {
  try {
    await fsp.lstat(abs);
    return true;
  } catch {
    return false;
  }
}

export function existsSync(abs: string): boolean {
  try {
    fs.lstatSync(abs);
    return true;
  } catch {
    return false;
  }
}

export interface WalkEntry {
  rel: string;
  /** 'jex': a Joplin export file, converted by the Joplin importer. */
  kind: 'dir' | 'note' | 'jex';
  size: number;
  mtimeMs: number;
}

/** Lists notebooks (folders) and notes under a space root. Never follows symlinks. */
export async function walkSpace(root: string): Promise<WalkEntry[]> {
  const out: WalkEntry[] = [];
  async function visit(relDir: string, depth: number): Promise<void> {
    if (depth > 32) return;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(relDir ? path.join(root, relDir) : root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (isIgnoredName(e.name)) continue;
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (isAssetDirName(e.name)) continue;
        out.push({ rel, kind: 'dir', size: 0, mtimeMs: 0 });
        await visit(rel, depth + 1);
      } else if (e.isFile() && isNoteFile(e.name)) {
        try {
          const st = await fsp.lstat(path.join(root, rel));
          out.push({ rel, kind: 'note', size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
        } catch {
          /* vanished */
        }
      } else if (e.isFile() && /\.jex$/i.test(e.name)) {
        out.push({ rel, kind: 'jex', size: 0, mtimeMs: 0 });
      }
    }
  }
  await visit('', 0);
  return out;
}

export async function dirSize(abs: string): Promise<number> {
  let n = 0;
  try {
    for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
      if (e.isDirectory()) n += await dirSize(path.join(abs, e.name));
      else if (e.isFile() && isNoteFile(e.name)) n++;
    }
  } catch {
    /* ignore */
  }
  return n;
}

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  heic: 'image/heic',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json',
  zip: 'application/zip',
};

export function mimeFor(file: string): string {
  const ext = path.extname(file).slice(1).toLowerCase();
  return MIME[ext] ?? 'application/octet-stream';
}

/** Types safe to show inline in the browser (everything else downloads). */
export function isInlineSafe(mime: string): boolean {
  return /^(image\/(png|jpeg|gif|webp|avif|svg\+xml|bmp|x-icon)|application\/pdf|audio\/|video\/|text\/plain)/.test(mime);
}
