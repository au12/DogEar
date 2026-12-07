import { setDevSink } from './bridge';
import type { OpenConfig } from './main';

/**
 * Running in a plain browser (development and the automated tests): play the app's part
 * with fetch, against a DogEar server reached through the dev server's proxy.
 * Open /?note=<id or title>; sign in at the prompt if needed.
 */

interface Api {
  open: (cfg: OpenConfig) => void;
  insertImage: (src: string, alt?: string) => void;
  setNotes: (titles: string[]) => void;
}

const H = { 'X-Requested-With': 'dogear', 'Content-Type': 'application/json' };

async function json<T>(method: string, url: string, body?: unknown, csrf?: string): Promise<T> {
  const res = await fetch(url, { method, headers: csrf ? { ...H, 'X-DogEar-CSRF': csrf } : H, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status}`);
  return res.json() as Promise<T>;
}

interface State {
  session: string | null;
  csrf: string | null;
  user: { id: number; displayName: string; color: string } | null;
}

export async function boot(api: Api): Promise<void> {
  const log: unknown[] = [];
  (window as unknown as { __messages: unknown[] }).__messages = log;
  setDevSink((msg) => {
    log.push(msg);
    if (msg.type === 'requestImage') {
      const src = prompt('Picture address');
      if (src) api.insertImage(src, 'picture');
    } else if (msg.type === 'openLink') window.open(msg.href, '_blank', 'noopener');
  });
  let st = await json<State>('GET', '/api/auth/state');
  const params = new URLSearchParams(location.search);
  if (st.session !== 'full') {
    const username = params.get('u') ?? prompt('Username') ?? '';
    const password = params.get('p') ?? prompt('Password') ?? '';
    await json('POST', '/api/auth/login', { username, password });
    st = await json<State>('GET', '/api/auth/state');
  }
  const sync = await json<{ notes: Array<{ id: string; title: string; spaceId: number; path: string; writable: boolean }> }>('GET', '/api/sync?since=0&epoch=0');
  api.setNotes(sync.notes.map((n) => n.title));
  const want = params.get('note') ?? '';
  const note = sync.notes.find((n) => n.id === want) ?? sync.notes.find((n) => n.title.toLowerCase() === want.toLowerCase()) ?? sync.notes[0];
  if (!note) return;
  const y = await json<{ items: Array<{ update?: string }> }>('POST', '/api/ysync', { items: [{ id: note.id }] }, st.csrf ?? undefined);
  const theme = params.get('theme') === 'dark' || (!params.get('theme') && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  api.open({
    id: note.id,
    state: y.items[0]?.update ?? '',
    readOnly: !note.writable,
    live: params.get('live') !== '0',
    server: location.origin,
    csrf: st.csrf ?? '',
    user: st.user ? { id: st.user.id, name: st.user.displayName, color: st.user.color } : undefined,
    spaceId: note.spaceId,
    notePath: note.path,
    theme,
    focus: params.get('focus') === '1',
    kind: params.get('kind') === 'markdown' ? 'markdown' : 'rich',
    mode: params.get('mode') === 'read' ? 'read' : 'edit',
    toolbar: params.get('toolbar') === 'none' ? 'none' : 'phone',
    platform: (params.get('platform') as OpenConfig['platform']) ?? undefined,
  });
}
