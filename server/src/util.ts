import crypto from 'node:crypto';

export const ID_RE = /^[A-Za-z0-9_-]{12,32}$/;

/** 16-character URL-safe random id (96 bits). Clients may generate the same shape. */
export function newId(): string {
  return crypto.randomBytes(12).toString('base64url');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(data: string | Buffer | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** Short content hash used to detect file changes. */
export function contentHash(text: string): string {
  return sha256(text).slice(0, 32);
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
// Characters that are illegal or troublesome in file names on Linux, macOS (SMB) and Windows.
const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const MAX_NAME_BYTES = 200; // leaves room for " (99)" + ".md" under the 255-byte limit

function clampBytes(s: string, max: number): string {
  if (Buffer.byteLength(s) <= max) return s;
  let out = '';
  for (const ch of s) {
    if (Buffer.byteLength(out + ch) > max) break;
    out += ch;
  }
  return out;
}

/**
 * Turns a note title or notebook name into a safe file/folder name.
 * The result is also what the app shows as the title, so keep it readable.
 */
export function safeName(input: string, fallback = 'Untitled'): string {
  let s = String(input ?? '').normalize('NFC');
  s = s.replace(/[/\\|]/g, ' - ').replace(/:/g, ' -').replace(/[*?"<>]/g, '').replace(ILLEGAL, '');
  s = s.replace(/\s+/g, ' ').trim();
  // No hidden names, no names the app reserves, no trailing dots or spaces (Windows/SMB).
  s = s.replace(/^[.@#~$]+/, '').replace(/[. ]+$/, '').trim();
  if (/^_(attachments|resources)$/i.test(s)) s = s.slice(1);
  s = clampBytes(s, MAX_NAME_BYTES).replace(/[. ]+$/, '').trim();
  if (!s) s = fallback;
  if (WINDOWS_RESERVED.test(s)) s = `${s}_`;
  return s;
}

/** Safe file name for an uploaded attachment: no spaces, keeps the extension. */
export function safeAttachmentName(input: string): string {
  const raw = String(input ?? '').normalize('NFC').split(/[\\/]/).pop() || 'file';
  const dot = raw.lastIndexOf('.');
  let base = dot > 0 ? raw.slice(0, dot) : raw;
  let ext = dot > 0 ? raw.slice(dot + 1) : '';
  base = base.replace(ILLEGAL, '').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  ext = ext.replace(/[^A-Za-z0-9]/g, '').toLowerCase().slice(0, 10);
  base = clampBytes(base || 'file', 120);
  if (WINDOWS_RESERVED.test(base)) base = `${base}_`;
  return ext ? `${base}.${ext}` : base;
}

/** "Name", "Name (2)", "Name (3)"… until `taken` says no. */
export function uniqueName(base: string, ext: string, taken: (candidate: string) => boolean): string {
  let candidate = `${base}${ext}`;
  for (let i = 2; taken(candidate); i++) candidate = `${base} (${i})${ext}`;
  return candidate;
}

/** Splits a relative '/'-separated path, rejecting anything that could escape. */
export function splitRel(rel: string): string[] | null {
  if (typeof rel !== 'string') return null;
  if (rel === '') return [];
  if (rel.includes('\0') || rel.startsWith('/') || rel.includes('\\')) return null;
  const parts = rel.split('/');
  for (const p of parts) if (!p || p === '.' || p === '..') return null;
  return parts;
}

export function parentRel(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

export function baseRel(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? rel : rel.slice(i + 1);
}

export function joinRel(...parts: string[]): string {
  return parts.filter((p) => p !== '').join('/');
}

/** Serializes async work per key. */
export class KeyedLock {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }
}

export function clampStr(s: unknown, max: number): string {
  return String(s ?? '').slice(0, max);
}

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
