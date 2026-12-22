// The list the apps keep files for offline from: it has to have every file a note uses (a picture
// missing here is a picture missing on a plane), and nothing the person couldn't open anyway.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileTargets } from '../src/markdown.js';
import { type Client, type TestServer, login, makeServer } from './helpers.js';

const paths = (text: string, note = 'Work/Plan.md') => fileTargets(text, 1, note).map((f) => `${f.spaceId}:${f.path}`);

describe('the files a note uses', () => {
  it('finds every way of writing one', () => {
    expect(paths('![p](_attachments/a%20b.png "T") and [doc](<../_resources/Q1 (final).pdf>)')).toEqual(['1:Work/_attachments/a b.png', '1:_resources/Q1 (final).pdf']);
    expect(paths('<img src="../_resources/x.png" width="300"> <a href=\'../_resources/m&amp;s.docx\'>m</a> <video controls src=clip.mp4>')).toEqual([
      '1:_resources/x.png',
      '1:_resources/m&s.docx',
      '1:Work/clip.mp4',
    ]);
    expect(paths('See ![chart][c].\n\n[c]: _attachments/chart.png "Chart"\n')).toEqual(['1:Work/_attachments/chart.png']);
    expect(paths('[f](https://notes.example.com/api/files/2/_attachments/r%20s.pdf?x=1)')).toEqual(['2:_attachments/r s.pdf']);
  });

  it('leaves out notes and web addresses, but not a Markdown file that was attached', () => {
    expect(paths('[n](Other.md) [w](https://example.com/a.png) [up](../../../etc/passwd) [m](_attachments/readme.md)')).toEqual(['1:Work/_attachments/readme.md']);
  });
});

describe('GET /api/offline-files', () => {
  let s: TestServer;
  let adam: Client;
  let jane: Client;
  let adamId: number;
  let shared: any;
  let priv: any;
  const file = (...p: string[]) => path.join(s.store.spaceRoot(adamId), ...p);
  const put = async (abs: string, body: string) => {
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, body);
  };
  const list = async (c: Client) => (await c.call('GET', '/api/offline-files')).json.files as Array<{ spaceId: number; path: string; size: number; etag: string }>;

  beforeAll(async () => {
    s = await makeServer();
    adam = await login(s, 'adam');
    jane = await login(s, 'jane');
    adamId = s.store.users().find((u) => u.username === 'adam')!.id;
    const janeId = s.store.users().find((u) => u.username === 'jane')!.id;
    shared = (await adam.call('POST', '/api/folders', { name: 'Shared' })).json;
    priv = (await adam.call('POST', '/api/folders', { name: 'Private' })).json;
    await adam.call('PUT', `/api/folders/${shared.id}/shares/${janeId}`, { permission: 'write' });
    await put(file('_resources', 'photo.png'), 'PHOTO');
    await put(file('_resources', 'secret.pdf'), 'SECRET!');
    await adam.call('POST', '/api/notes', { folderId: shared.id, title: 'Trip', text: '![p](../_resources/photo.png) ![gone](../_resources/gone.png)' });
    await adam.call('POST', '/api/notes', { folderId: priv.id, title: 'Diary', text: '[s](../_resources/secret.pdf) ![p](../_resources/photo.png)' });
  });
  afterAll(() => s.close());

  it('lists each file once, with the size and tag it is served with, and leaves out links to nothing', async () => {
    const files = await list(adam);
    expect(files.map((f) => f.path).sort()).toEqual(['_resources/photo.png', '_resources/secret.pdf']);
    for (const f of files) {
      const res = await adam.call('GET', `/api/files/${f.spaceId}/${f.path}`);
      expect(res.status).toBe(200);
      expect(res.headers.etag).toBe(f.etag);
      expect(Number(res.headers['content-length'])).toBe(f.size);
    }
  });

  it('gives someone else only what they could open, even when they link to the rest', async () => {
    await jane.call('POST', '/api/notes', { folderId: shared.id, title: 'Sneaky', text: `[s](../_resources/secret.pdf) /api/files/${adamId}/_resources/secret.pdf` });
    expect((await list(jane)).map((f) => f.path)).toEqual(['_resources/photo.png']);
  });

  it('follows changes: a new upload, a replaced file, a note edited or trashed', async () => {
    const n = (await adam.call('POST', '/api/notes', { folderId: priv.id, title: 'New', text: 'nothing' })).json;
    const saved = await s.store.saveAttachment(adamId, n.id, 'scan.pdf', Buffer.from('PDF'));
    expect((await list(adam)).some((f) => f.path === saved.path)).toBe(false);
    const m = (await adam.call('POST', '/api/notes', { folderId: priv.id, title: 'With file', text: `[scan](${saved.url})` })).json;
    const before = (await list(adam)).find((f) => f.path === saved.path)!;
    expect(before.size).toBe(3);
    await put(file(saved.path), 'PDF, longer');
    const after = (await list(adam)).find((f) => f.path === saved.path)!;
    expect(after.size).toBe(11);
    expect(after.etag).not.toBe(before.etag);
    await adam.call('DELETE', `/api/notes/${m.id}`);
    expect((await list(adam)).some((f) => f.path === saved.path)).toBe(false);
  });

  it('needs a session', async () => {
    const res = await s.app.inject({ method: 'GET', url: '/api/offline-files', headers: { 'x-requested-with': 'dogear' } });
    expect(res.statusCode).toBe(401);
  });
});
