/* DogEar service worker: keeps the app itself available offline. Notes live in IndexedDB, not here. */
const VERSION = '__VERSION__';
const ASSETS = __ASSETS__;
const SHELL = `dogear-shell-${VERSION}`;
const FILES = 'dogear-files';
const MAX_FILES = 400;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await cache.addAll(ASSETS);
      try {
        const res = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
        if (res.ok) await cache.put('/', res);
      } catch {
        /* offline during install: the next visit fills it */
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('dogear-shell-') && key !== SHELL) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'skip-waiting') self.skipWaiting();
});

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

async function page(request) {
  const cache = await caches.open(SHELL);
  try {
    const res = await Promise.race([fetch(request), timeout(5000)]);
    if (res.ok && res.headers.get('content-type')?.includes('text/html')) await cache.put('/', res.clone());
    return res;
  } catch {
    return (await cache.match('/')) ?? new Response('DogEar is offline and has not been opened on this device before.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  }
}

async function asset(request) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) await cache.put(request, res.clone());
  return res;
}

async function trim(cache) {
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_FILES))) await cache.delete(k);
}

/** Pictures and attachments: show the saved copy at once, refresh it in the background. */
async function file(request) {
  const cache = await caches.open(FILES);
  const hit = await cache.match(request);
  const fresh = fetch(request)
    .then(async (res) => {
      if (res.ok && res.status === 200) {
        await cache.put(request, res.clone());
        void trim(cache);
      }
      return res;
    })
    .catch(() => null);
  if (hit) return hit;
  return (await fresh) ?? new Response('', { status: 504 });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/files/')) return event.respondWith(file(request));
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') return;
  if (request.mode === 'navigate') return event.respondWith(page(request));
  if (url.pathname.startsWith('/assets/') || ASSETS.includes(url.pathname)) return event.respondWith(asset(request));
});
