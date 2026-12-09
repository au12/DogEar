/**
 * Talking to the app around the page: the Android app (a WebView) or the iPhone, iPad and Mac
 * apps (a WKWebView). The page runs inside the app; the app owns the network, the session and
 * storage. Messages to the app are JSON strings; the app calls back into `window.DogEar`.
 *
 * Android: newer WebViews inject `DogEarNative` with postMessage (replies arrive as message
 * events, only for this page's origin); older ones expose post() and call DogEarReceive.
 * Apple: messages go to `webkit.messageHandlers.dogear`; the app calls DogEarReceive.
 */

interface NativeHost {
  postMessage?(json: string): void;
  post?(json: string): void;
  onmessage?: ((e: MessageEvent<string>) => void) | null;
}

interface AppleHost {
  postMessage(json: string): void;
}

declare global {
  interface Window {
    DogEarNative?: NativeHost;
    DogEarReceive?: (json: string) => void;
    webkit?: { messageHandlers?: { dogear?: AppleHost } };
  }
}

const apple = () => (typeof window !== 'undefined' ? window.webkit?.messageHandlers?.dogear : undefined);

/** Messages from the app: { fn, args } calls on the page's API. */
export function onNative(handler: (fn: string, args: unknown[]) => void): void {
  const dispatch = (raw: string) => {
    try {
      const m = JSON.parse(raw) as { fn: string; args?: unknown[] };
      handler(m.fn, m.args ?? []);
    } catch (e) {
      post({ type: 'log', level: 'error', message: `Bad message from the app: ${String(e)}` });
    }
  };
  window.DogEarReceive = dispatch;
  const host = window.DogEarNative;
  if (host && typeof host.postMessage === 'function') host.onmessage = (e) => dispatch(e.data);
}

export interface ToolbarSnapshot {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  highlight: boolean;
  code: boolean;
  link: boolean;
  block: string;
  list: string | null;
  quote: boolean;
  table: boolean;
  canIndent: boolean;
  canOutdent: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export type Outgoing =
  | { type: 'ready' }
  | { type: 'state'; id: string; state: string; text: string; dirty: boolean }
  | { type: 'status'; id: string; status: string }
  | { type: 'peers'; id: string; peers: Array<{ name: string; color: string }> }
  | { type: 'openLink'; href: string }
  | { type: 'openWiki'; target: string }
  | { type: 'openTag'; tag: string }
  | { type: 'openNote'; id: string }
  | { type: 'requestImage' }
  | { type: 'requestFile' }
  | { type: 'upload'; rid: number; name: string; mime: string; data: string }
  | { type: 'message'; text: string }
  | { type: 'focus'; focused: boolean }
  /** A formula is being edited (its keyboard is up): Back should close it first. */
  | { type: 'formula'; editing: boolean }
  | { type: 'toolbar'; state: ToolbarSnapshot | null }
  | { type: 'signedOut' }
  | { type: 'ws:open'; sid: number; url: string }
  | { type: 'ws:send'; sid: number; data: string }
  | { type: 'ws:close'; sid: number; code: number; reason: string }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string };

let devSink: ((msg: Outgoing) => void) | null = null;

/** In a plain browser (testing), messages go here instead. */
export function setDevSink(fn: (msg: Outgoing) => void): void {
  devSink = fn;
}

export const hasNative = () => typeof window !== 'undefined' && (!!window.DogEarNative || !!apple());

export function post(msg: Outgoing): void {
  const json = JSON.stringify(msg);
  const a = apple();
  if (a) {
    a.postMessage(json);
    return;
  }
  const host = window.DogEarNative;
  if (!host) devSink?.(msg);
  else if (typeof host.postMessage === 'function') host.postMessage(json);
  else host.post?.(json);
}

// ---------------------------------------------------------------- base64

export function toB64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}

export function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- a WebSocket that the app opens

const sockets = new Map<number, NativeSocket>();
let nextSid = 1;

/**
 * The live connection. The app opens the real socket (it has the session and sends the
 * server's own origin); this stands in for it inside the page, for the Hocuspocus provider.
 */
export class NativeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readyState = 0;
  binaryType: BinaryType = 'arraybuffer';
  identifier?: number;
  readonly url: string;
  readonly protocol = '';
  readonly extensions = '';
  bufferedAmount = 0;
  private readonly sid: number;

  constructor(url: string | URL) {
    super();
    this.url = String(url);
    this.sid = nextSid++;
    sockets.set(this.sid, this);
    post({ type: 'ws:open', sid: this.sid, url: this.url });
  }

  send(data: ArrayBufferLike | ArrayBufferView | string): void {
    if (this.readyState !== 1) return;
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    post({ type: 'ws:send', sid: this.sid, data: toB64(bytes) });
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    post({ type: 'ws:close', sid: this.sid, code, reason });
  }

  /** Called by the app. */
  static event(sid: number, kind: 'open' | 'message' | 'close' | 'error', data?: string, code?: number, reason?: string): void {
    const ws = sockets.get(sid);
    if (!ws) return;
    switch (kind) {
      case 'open':
        ws.readyState = 1;
        ws.dispatchEvent(new Event('open'));
        break;
      case 'message': {
        const bytes = fromB64(data ?? '');
        ws.dispatchEvent(new MessageEvent('message', { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }));
        break;
      }
      case 'error':
        ws.dispatchEvent(new Event('error'));
        break;
      case 'close':
        ws.readyState = 3;
        sockets.delete(sid);
        ws.dispatchEvent(new CloseEvent('close', { code: code ?? 1006, reason: reason ?? '', wasClean: code === 1000 }));
        break;
    }
  }

  /** The app lost its connection to everything (sign-out, leaving the note). */
  static closeAll(): void {
    for (const [sid] of sockets) NativeSocket.event(sid, 'close', undefined, 1001, 'gone');
  }
}

// ---------------------------------------------------------------- files the app uploads for the page

const uploads = new Map<number, (r: { url: string; name: string; mime: string } | null) => void>();
let nextRid = 1;

function readAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result ?? '');
      resolve(s.slice(s.indexOf(',') + 1));
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** Too big to hand over in one message; the app's own picker takes larger files. */
export const MAX_PAGE_UPLOAD = 40 * 1024 * 1024;

/** A pasted or dropped file: the app uploads it with the session and answers with where it went. */
export async function uploadThroughApp(file: File): Promise<{ url: string; name: string; mime: string } | null> {
  if (file.size > MAX_PAGE_UPLOAD) {
    post({ type: 'message', text: `“${file.name}” is too large to drop in. Use Add a file instead.` });
    return null;
  }
  const rid = nextRid++;
  const data = await readAsBase64(file);
  const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
  return new Promise((resolve) => {
    uploads.set(rid, resolve);
    post({ type: 'upload', rid, name, mime: file.type || 'application/octet-stream', data });
  });
}

/** Called by the app when an upload finished (null: it failed, and the app said why). */
export function uploaded(rid: number, result: { url: string; name: string; mime: string } | null): void {
  const done = uploads.get(rid);
  uploads.delete(rid);
  done?.(result);
}
