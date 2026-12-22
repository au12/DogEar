import { signal } from '@preact/signals';
import { api, isNetworkError, ApiError } from './api';
import { me } from './state';
import { fileUrl } from './util';

/**
 * Pictures and files for offline, in the installed app: every one the notes use is fetched into
 * its own cache, which the service worker answers from (sw.template.js). In a browser tab only
 * what you've looked at is kept, as anywhere else on the web.
 */
const KEPT = 'dogear-files-kept'; // wipeLocal clears every cache that starts with dogear-files
const EVERY_MS = 10_000;
const RETRY_MS = 5 * 60_000;

interface OfflineFile {
  spaceId: number;
  path: string;
  size: number;
  etag: string;
}

export interface FilesState {
  total: number;
  have: number;
  running: boolean;
  /** The browser won't give DogEar the space for the rest. */
  full: boolean;
}

export const filesState = signal<FilesState | null>(null);

export function isInstalled(): boolean {
  return (
    ['standalone', 'minimal-ui', 'window-controls-overlay'].some((m) => window.matchMedia(`(display-mode: ${m})`).matches) ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

const canKeep = () => 'caches' in window && 'serviceWorker' in navigator && isInstalled();
const bare = (etag: string | null) => (etag ?? '').replace(/^W\//, '');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let running = false;
let again = false;
let checked = 0;
let later: ReturnType<typeof setTimeout> | undefined;

function soon(ms: number, keep: () => boolean): void {
  clearTimeout(later);
  later = setTimeout(() => void fileSync(keep), ms);
}

/** Brings the kept files in step with the server's list. What's fetched stays, so a run cut short goes on. */
export async function fileSync(keep: () => boolean): Promise<void> {
  if (!keep() || !me.value || !canKeep()) return;
  if (running) {
    again = true;
    return;
  }
  // Every save anywhere starts a sync; asking for the whole list each time is too much.
  const since = Date.now() - checked;
  if (since >= 0 && since < EVERY_MS) return soon(EVERY_MS - since, keep);
  running = true;
  again = false;
  let done = false;
  try {
    done = await run(keep);
  } catch (err) {
    console.warn('DogEar: keeping files for offline stopped', err);
  } finally {
    running = false;
    if (filesState.value?.running) filesState.value = { ...filesState.value, running: false };
  }
  if (done) checked = Date.now();
  const s = filesState.value;
  if (again) soon(EVERY_MS, keep);
  else if (!done || (s && s.have < s.total && !s.full)) soon(RETRY_MS, keep);
}

/** False: the server couldn't be reached, so there's more to do. */
async function run(keep: () => boolean): Promise<boolean> {
  const uid = me.value?.id;
  let list: OfflineFile[];
  try {
    list = (await api<{ files: OfflineFile[] }>('GET', '/api/offline-files', undefined, { timeoutMs: 60_000 })).files;
  } catch (err) {
    if (isNetworkError(err)) return false;
    return err instanceof ApiError && err.status === 404;
  }
  const cache = await caches.open(KEPT);
  const want = new Map(list.map((f) => [new URL(fileUrl(f.spaceId, f.path), location.origin).href, f]));
  for (const k of await cache.keys()) {
    const f = want.get(k.url);
    if (!f) await cache.delete(k);
    else if (bare((await cache.match(k, { ignoreVary: true }))?.headers.get('etag') ?? null) === bare(f.etag)) want.delete(k.url);
  }
  // Small ones first: most notes are whole sooner.
  const todo = [...want].sort((a, b) => a[1].size - b[1].size);
  let have = list.length - todo.length;
  let full = false;
  let lost = false;
  const show = (busy: boolean) => (filesState.value = { total: list.length, have, running: busy, full });
  show(todo.length > 0);

  const worker = async () => {
    while (!lost && !full && keep() && me.value?.id === uid) {
      const next = todo.shift();
      if (!next) return;
      const [url, f] = next;
      // Stays well under the server's limit on requests, so nothing else waits for this.
      await sleep(180);
      for (let tries = 0; tries < 3; tries++) {
        try {
          const res = await fetch(url, { headers: { 'X-Requested-With': 'dogear' }, credentials: 'same-origin', cache: 'no-store' });
          if (res.status === 401) {
            lost = true;
            break;
          }
          if (res.status === 429 || res.status >= 500) {
            await sleep((Number(res.headers.get('Retry-After')) || 5) * 1000);
            continue;
          }
          if (!res.ok) break;
          const body = await res.blob();
          if (body.size !== f.size || bare(res.headers.get('etag')) !== bare(f.etag)) continue; // cut short, or changed just now
          const headers = new Headers(res.headers);
          headers.delete('content-encoding');
          headers.set('etag', f.etag);
          if (me.value?.id !== uid) return; // signed out meanwhile
          await cache.put(url, new Response(body, { status: 200, headers }));
          have++;
          show(true);
          break;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'QuotaExceededError') {
            full = true;
            break;
          }
          if (!navigator.onLine || tries === 2) lost = true;
          else await sleep(2000 * (tries + 1));
        }
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (me.value?.id !== uid) {
    filesState.value = null;
    return true;
  }
  show(false);
  return !lost;
}
