export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return b64encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64encode(u8: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) s += String.fromCharCode(...u8.subarray(i, i + chunk));
  return btoa(s);
}

export function b64decode(str: string): Uint8Array {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  const wrapped = (...args: A) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      t = undefined;
      fn(...args);
    }, ms);
  };
  wrapped.flush = (...args: A) => {
    if (t) clearTimeout(t);
    t = undefined;
    fn(...args);
  };
  wrapped.cancel = () => {
    if (t) clearTimeout(t);
    t = undefined;
  };
  return wrapped;
}

const rtf = typeof Intl !== 'undefined' ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;

export function relTime(ms: number, now = Date.now()): string {
  const diff = now - ms;
  if (diff < 45_000) return 'just now';
  if (diff < 60 * 60_000) return rtf ? rtf.format(-Math.round(diff / 60_000), 'minute') : `${Math.round(diff / 60_000)} min ago`;
  const d = new Date(ms);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (ms >= startOfToday) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (ms >= startOfToday - 86_400_000) return 'Yesterday';
  if (ms >= startOfToday - 6 * 86_400_000) return d.toLocaleDateString(undefined, { weekday: 'long' });
  if (d.getFullYear() === today.getFullYear()) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fullTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function cls(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Mirrors the server's file-name rules so the title you see is the title you get. */
export function safeName(input: string, fallback = 'Untitled'): string {
  let s = String(input ?? '').normalize('NFC');
  s = s
    .replace(/[/\\|]/g, ' - ')
    .replace(/:/g, ' -')
    .replace(/[*?"<>]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[.@#~$]+/, '').replace(/[. ]+$/, '').trim();
  if (/^_(attachments|resources)$/i.test(s)) s = s.slice(1);
  const enc = new TextEncoder();
  if (enc.encode(s).length > 200) {
    let out = '';
    for (const ch of s) {
      if (enc.encode(out + ch).length > 200) break;
      out += ch;
    }
    s = out.replace(/[. ]+$/, '').trim();
  }
  if (!s) s = fallback;
  if (WINDOWS_RESERVED.test(s)) s = `${s}_`;
  return s;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 1)).toUpperCase();
}

export function isMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

export const modKey = () => (isMac() ? '⌘' : 'Ctrl');

/** Path helpers for space-relative paths ("Work/Projects/Plan.md"). */
export function dirOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

export function resolveRelative(notePath: string, url: string): string | null {
  if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('/') || url.startsWith('#') || url.startsWith('?')) return null;
  const pathPart = url.split(/[?#]/)[0];
  if (!pathPart) return null;
  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    /* keep raw */
  }
  const out: string[] = dirOf(notePath) ? dirOf(notePath).split('/') : [];
  for (const seg of decoded.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.join('/');
}

export function fileUrl(spaceId: number, spacePath: string): string {
  return `/api/files/${spaceId}/${spacePath.split('/').map(encodeURIComponent).join('/')}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
