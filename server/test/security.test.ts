// Regression tests for the problems found by the December 2026 security review (see
// docs/security.md). Each one failed before its fix.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Secret, TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type TestServer, PASSWORD, login, makeServer } from './helpers.js';

let s: TestServer;
let adam: Client;
let jane: Client;
let adamId: number;
let janeId: number;
let adamRoot: string;
let janeRoot: string;
let shared: { id: string; path: string };
let priv: { id: string; path: string };

const adamFile = (...parts: string[]) => path.join(s.store.spaceRoot(adamId), ...parts);
const janeFile = (...parts: string[]) => path.join(s.store.spaceRoot(janeId), ...parts);
const fileUrl = (spaceId: number, rel: string) => `/api/files/${spaceId}/${rel.split('/').map(encodeURIComponent).join('/')}`;

async function put(abs: string, body: string) {
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, body);
}

beforeAll(async () => {
  s = await makeServer();
  adam = await login(s, 'adam');
  jane = await login(s, 'jane');
  adamId = s.store.users().find((u) => u.username === 'adam')!.id;
  janeId = s.store.users().find((u) => u.username === 'jane')!.id;
  adamRoot = (await adam.call('GET', '/api/sync')).json.folders.find((f: any) => f.path === '').id;
  janeRoot = (await jane.call('GET', '/api/sync')).json.folders.find((f: any) => f.path === '' && f.access === 'owner').id;
  shared = (await adam.call('POST', '/api/folders', { parentId: adamRoot, name: 'Shared' })).json;
  priv = (await adam.call('POST', '/api/folders', { parentId: adamRoot, name: 'Private' })).json;
  expect((await adam.call('PUT', `/api/folders/${shared.id}/shares/${janeId}`, { permission: 'write' })).status).toBe(200);
  await adam.call('POST', '/api/notes', { folderId: priv.id, title: 'Diary', text: 'Nobody else reads this.' });
  // Like a Joplin import: attachments in one top-level _resources folder.
  await put(adamFile('_resources', 'photo.png'), 'PHOTO');
  await put(adamFile('_resources', 'secret.png'), 'SECRET');
  await put(adamFile('Shared', '_attachments', 'inshare.png'), 'IN-SHARE');
  await adam.call('POST', '/api/notes', { folderId: shared.id, title: 'Trip', text: 'Look: ![p](../_resources/photo.png)' });
});

afterAll(async () => {
  await s.close();
});

describe('files of a shared space', () => {
  it("opens files in a shared notebook and attachments the owner linked from it, and nothing else", async () => {
    const note = await jane.call('POST', '/api/notes', {
      folderId: shared.id,
      title: 'Links',
      text: '[d](../Private/Diary.md) ![s](../_resources/secret.png) ![p](../_resources/photo.png) ![i](_attachments/inshare.png)',
    });
    expect(note.status).toBe(200);
    expect((await jane.call('GET', fileUrl(adamId, 'Private/Diary.md'))).status).toBe(404);
    expect((await jane.call('GET', fileUrl(adamId, '_resources/secret.png'))).status).toBe(404);
    expect((await jane.call('GET', fileUrl(adamId, '_resources/photo.png'))).status).toBe(200);
    expect((await jane.call('GET', fileUrl(adamId, 'Shared/_attachments/inshare.png'))).status).toBe(200);
    // The owner still opens everything of theirs.
    expect((await adam.call('GET', fileUrl(adamId, '_resources/secret.png'))).status).toBe(200);
  });

  it('keeps an attachment open after the owner moves its note into a shared notebook, and after it moves inside it', async () => {
    await put(adamFile('Private', '_attachments', 'pic.png'), 'PIC');
    const note = (await adam.call('POST', '/api/notes', { folderId: priv.id, title: 'With picture', text: '![x](_attachments/pic.png)' })).json;
    expect((await jane.call('GET', fileUrl(adamId, 'Private/_attachments/pic.png'))).status).toBe(404);
    expect((await adam.call('PATCH', `/api/notes/${note.id}`, { folderId: shared.id })).status).toBe(200);
    expect((await jane.call('GET', fileUrl(adamId, 'Private/_attachments/pic.png'))).status).toBe(200);
    const sub = (await jane.call('POST', '/api/folders', { parentId: shared.id, name: 'Sub' })).json;
    expect((await jane.call('PATCH', `/api/notes/${note.id}`, { folderId: sub.id })).status).toBe(200);
    expect((await jane.call('GET', fileUrl(adamId, 'Private/_attachments/pic.png'))).status).toBe(200);
  });

  it('copies only the files the mover can open when a shared note moves into their own notes', async () => {
    const note = (
      await jane.call('POST', '/api/notes', {
        folderId: shared.id,
        title: 'Mule',
        text: '![s](../_resources/secret.png) ![p](../_resources/photo.png) ![i](_attachments/inshare.png) [d](../Private/Diary.md)',
      })
    ).json;
    expect((await jane.call('PATCH', `/api/notes/${note.id}`, { folderId: janeRoot })).status).toBe(200);
    const copied = fs.existsSync(janeFile('_attachments')) ? fs.readdirSync(janeFile('_attachments')).sort() : [];
    expect(copied).toEqual(['inshare.png', 'photo.png']);
    expect(fs.readFileSync(janeFile('_attachments', 'photo.png'), 'utf8')).toBe('PHOTO');
  });

  it("doesn't let a link written in your own notes count as the owner's after moving it into theirs", async () => {
    const note = (await jane.call('POST', '/api/notes', { folderId: janeRoot, title: 'Trojan', text: '![x](_resources/secret.png)' })).json;
    expect((await jane.call('PATCH', `/api/notes/${note.id}`, { folderId: shared.id })).status).toBe(200);
    expect((await jane.call('GET', fileUrl(adamId, '_resources/secret.png'))).status).toBe(404);
  });

  it("doesn't show someone else's note to a create that names its id", async () => {
    const diary = s.store.noteByPath(adamId, 'Private/Diary.md')!;
    const res = await jane.call('POST', '/api/notes', { id: diary.id, folderId: janeRoot, title: 'x' });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.json)).not.toContain('Diary');
    // Sending your own create again still gets your note back.
    const mine = (await jane.call('POST', '/api/notes', { id: 'retry-id-0000001', folderId: janeRoot, title: 'Mine' })).json;
    const again = await jane.call('POST', '/api/notes', { id: 'retry-id-0000001', folderId: janeRoot, title: 'Mine' });
    expect(again.status).toBe(200);
    expect(again.json.id).toBe(mine.id);
  });
});

describe('requests', () => {
  it('runs the API checks on paths the router decodes', async () => {
    const login = await s.app.inject({
      method: 'POST',
      url: '/%61pi/auth/login',
      headers: { origin: 'https://evil.example', host: `127.0.0.1:${s.port}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ username: 'adam', password: PASSWORD }),
    });
    expect(login.statusCode).toBe(403);
    const state = await s.app.inject({ method: 'GET', url: '/%61pi/auth/state', headers: { host: `127.0.0.1:${s.port}` } });
    expect(state.headers['cache-control']).toBe('no-store');
  });

  it("keeps a forwarded host out of the page's security policy unless it's a plain host", async () => {
    const res = await s.app.inject({
      method: 'GET',
      url: '/',
      headers: { host: `127.0.0.1:${s.port}`, 'x-forwarded-host': 'evil.example; script-src *', 'x-forwarded-proto': 'https' },
    });
    const csp = String(res.headers['content-security-policy']);
    expect(csp).not.toContain('evil');
    expect(csp.match(/script-src/g)).toHaveLength(1);
  });

  it('survives malformed WebSocket requests', async () => {
    for (const target of ['//[::x', 'http://[', '/api/collab?%zz', '*']) {
      await new Promise<void>((resolve) => {
        const sock = net.connect(s.port, '127.0.0.1', () => {
          sock.write(
            `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nOrigin: ${s.origin}\r\nCookie: ${adam.cookie}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
              'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
          );
        });
        sock.on('data', () => sock.destroy());
        sock.on('error', () => resolve());
        sock.on('close', () => resolve());
        setTimeout(() => sock.destroy(), 1000);
      });
    }
    const res = await fetch(`${s.origin}/healthz`);
    expect(res.status).toBe(200);
  });

  it('searches for text with control characters in it', async () => {
    expect((await adam.call('GET', '/api/search?q=%00')).status).toBe(200);
    expect((await adam.call('GET', '/api/search?q=a%00b%07c')).status).toBe(200);
  });
});

describe('two-step sign-in', () => {
  it('limits wrong codes per account, however many addresses they come from', async () => {
    const begin = await jane.call('POST', '/api/me/totp/begin');
    const totp = new TOTP({ secret: Secret.fromBase32(begin.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
    expect((await jane.call('POST', '/api/me/totp/enable', { code: totp.generate() })).status).toBe(200);
    const from = async (ip: string) => {
      const res = await s.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-requested-with': 'dogear', origin: s.origin, host: `127.0.0.1:${s.port}`, 'x-forwarded-for': ip },
        payload: { username: 'jane', password: PASSWORD },
      });
      expect(res.json().next).toBe('mfa');
      const cookie = String(res.headers['set-cookie'])
        .split(',')
        .map((c) => c.split(';')[0].trim())
        .find((c) => c.startsWith('dogear_session='))!;
      const csrf = res.json().csrf as string;
      return (code: string) =>
        s.app.inject({
          method: 'POST',
          url: '/api/auth/mfa',
          headers: { cookie, 'x-requested-with': 'dogear', 'x-dogear-csrf': csrf, origin: s.origin, host: `127.0.0.1:${s.port}`, 'x-forwarded-for': ip },
          payload: { code },
        });
    };
    const wrong = () => String((Number(totp.generate()) + 500_000) % 1_000_000).padStart(6, '0');
    for (let i = 0; i < 10; i++) expect((await (await from(`203.0.113.${i + 1}`))(wrong())).statusCode).toBe(401);
    // A right password from yet another address doesn't buy more guesses, not even the right one.
    expect((await (await from('203.0.113.200'))(totp.generate())).statusCode).toBe(429);
  });
});
