/**
 * Talking to the Android app. The page runs in a WebView; the app owns the network, the
 * session and storage. Messages to the app are JSON strings through `DogEarNative.post`;
 * the app calls back into `window.DogEar`.
 */

/**
 * The app's side. Newer WebViews inject an object with postMessage (and deliver replies as
 * message events, only to this page's origin); older ones expose post() and call DogEarReceive.
 */
interface NativeHost {
  postMessage?(json: string): void;
  post?(json: string): void;
  onmessage?: ((e: MessageEvent<string>) => void) | null;
  addEventListener?(type: 'message', fn: (e: MessageEvent<string>) => void): void;
}

declare global {
  interface Window {
    DogEarNative?: NativeHost;
    DogEarReceive?: (json: string) => void;
  }
}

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

export type Outgoing =
  | { type: 'ready' }
  | { type: 'state'; id: string; state: string; text: string; dirty: boolean }
  | { type: 'status'; id: string; status: string }
  | { type: 'peers'; id: string; peers: Array<{ name: string; color: string }> }
  | { type: 'openLink'; href: string }
  | { type: 'openWiki'; target: string }
  | { type: 'openTag'; tag: string }
  | { type: 'requestImage' }
  | { type: 'focus'; focused: boolean }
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

export const hasNative = () => typeof window !== 'undefined' && !!window.DogEarNative;

export function post(msg: Outgoing): void {
  const host = window.DogEarNative;
  if (!host) devSink?.(msg);
  else if (typeof host.postMessage === 'function') host.postMessage(JSON.stringify(msg));
  else host.post?.(JSON.stringify(msg));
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
