import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { config as baseConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { Store } from '../src/store.js';
import { Collab } from '../src/collab.js';
import { Indexer } from '../src/indexer.js';
import { Hub } from '../src/events.js';
import { currentRev } from '../src/db.js';
import { type AppDeps, attachCollab, buildApp } from '../src/app.js';
import { hashPassword, loadSecretKey, pickColor } from '../src/auth.js';

export const PASSWORD = 'correct-horse-battery';

export async function makeServer(opts: { watch?: boolean } = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dogear-test-'));
  const config = {
    ...baseConfig,
    configDir: path.join(dir, 'config'),
    notesDir: path.join(dir, 'notes'),
    logLevel: 'warn',
    noWatch: !opts.watch,
    baseUrl: null,
  };
  await fsp.mkdir(config.notesDir, { recursive: true });
  loadSecretKey(config.configDir);
  const db = openDb(path.join(config.configDir, 'dogear.db'));
  const hub = new Hub(() => currentRev(db));
  const store = new Store(db, config.notesDir);
  const quiet = { info: () => {}, warn: (o: unknown, m?: string) => console.warn(m, o), error: (o: unknown, m?: string) => console.error(m, o) };
  const collab = new Collab(store, db, quiet, (ctx, noteId) => {
    const { access } = store.requireNote(ctx.userId as number, noteId, 'read');
    return { readOnly: access === 'read' };
  });
  store.hooks.spaceChanged = (id) => hub.notify(store.audience(id));
  store.hooks.accessChanged = (ids) => hub.notify(ids);
  store.hooks.noteGone = (id) => collab.closeNote(id);
  store.hooks.accessRevoked = (uid) => collab.recheckAccess(uid);
  const indexer = new Indexer(store, collab, config.notesDir, quiet, { joplinQuietMs: 800 });

  const hash = await hashPassword(PASSWORD);
  const now = Date.now();
  for (const [name, role] of [
    ['adam', 'admin'],
    ['jane', 'user'],
  ]) {
    db.prepare('INSERT INTO users (username, display_name, role, password_hash, color, created_ms, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      name,
      name[0].toUpperCase() + name.slice(1),
      role,
      hash,
      pickColor(db),
      now,
      now,
    );
  }
  for (const u of store.users()) await store.ensureSpace(u.id);
  if (opts.watch) indexer.start({ polling: false, rescanMinutes: 0 });

  const deps: AppDeps = { config, db, store, collab, indexer, hub, setup: { code: null }, live: { closeSession: () => {}, closeUser: () => {} } };
  const app = await buildApp({ ...deps, webDir: path.join(dir, 'no-web') });
  // buildApp copies deps; keep the same live object for attachCollab.
  const sockets = attachCollab(app, deps);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;

  async function close() {
    await indexer.stop();
    await collab.shutdown();
    sockets.close();
    hub.stop();
    await app.close();
    db.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }

  return { dir, config, db, store, collab, indexer, app, port, origin, close, deps };
}

export type TestServer = Awaited<ReturnType<typeof makeServer>>;

export interface Client {
  cookie: string;
  csrf: string;
  userId: number;
  call: (method: string, url: string, body?: unknown) => Promise<{ status: number; json: any; headers: Record<string, any> }>;
}

export async function login(s: TestServer, username: string, password = PASSWORD): Promise<Client> {
  const res = await s.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-requested-with': 'dogear', origin: s.origin, host: `127.0.0.1:${s.port}` },
    payload: { username, password },
  });
  if (res.statusCode !== 200) throw new Error(`login failed: ${res.body}`);
  const cookie = String(res.headers['set-cookie'])
    .split(',')
    .map((c) => c.split(';')[0].trim())
    .find((c) => c.startsWith('dogear_session='))!;
  const body = res.json();
  return makeClient(s, cookie, body.csrf);
}

export function makeClient(s: TestServer, cookie: string, csrf: string): Client {
  const userId = (s.db.prepare('SELECT user_id FROM sessions').all() as Array<{ user_id: number }>).length ? 0 : 0;
  const client: Client = {
    cookie,
    csrf,
    userId,
    call: async (method, url, body) => {
      const res = await s.app.inject({
        method: method as 'GET',
        url,
        headers: {
          cookie,
          'x-requested-with': 'dogear',
          'x-dogear-csrf': csrf,
          origin: s.origin,
          host: `127.0.0.1:${s.port}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        payload: body === undefined ? undefined : JSON.stringify(body),
      });
      let json: any = null;
      try {
        json = res.json();
      } catch {
        json = res.body;
      }
      return { status: res.statusCode, json, headers: res.headers };
    },
  };
  return client;
}

/** A live editing session in Node, as a browser would open it. */
export function connect(s: TestServer, client: Client, noteId: string) {
  const cookie = client.cookie;
  const origin = s.origin;
  class AuthedWS extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie, origin } });
    }
  }
  const doc = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${s.port}/api/collab`, WebSocketPolyfill: AuthedWS });
  const events: { closed?: string; denied?: string } = {};
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: `note:${noteId}`,
    document: doc,
    token: client.csrf,
    onClose: ({ event }) => {
      events.closed = event.reason;
    },
    onAuthenticationFailed: ({ reason }) => {
      events.denied = reason;
    },
  });
  provider.attach();
  const synced = new Promise<void>((resolve) => {
    if (provider.isSynced) resolve();
    provider.on('synced', () => resolve());
  });
  return {
    doc,
    provider,
    events,
    synced,
    text: () => doc.getText('content').toString(),
    destroy: () => {
      provider.destroy();
      socket.destroy();
    },
  };
}

export async function waitFor(cond: () => boolean | Promise<boolean>, ms = 8000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}
