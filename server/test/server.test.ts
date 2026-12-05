import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as Y from 'yjs';
import { Secret, TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type TestServer, PASSWORD, connect, login, makeServer, waitFor } from './helpers.js';

let s: TestServer;
let adam: Client;
let jane: Client;
let adamRoot: string;

beforeAll(async () => {
  s = await makeServer({ watch: true });
  adam = await login(s, 'adam');
  jane = await login(s, 'jane');
  const sync = await adam.call('GET', '/api/sync');
  adamRoot = sync.json.folders.find((f: any) => f.path === '').id;
});

afterAll(async () => {
  await s.close();
});

const notePath = (...parts: string[]) => path.join(s.config.notesDir, ...parts);

describe('security basics', () => {
  it('rejects a wrong password with a generic message', async () => {
    const res = await s.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-requested-with': 'dogear' },
      payload: { username: 'adam', password: 'nope-nope-nope' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('Wrong username or password');
  });

  it('refuses state changes without the CSRF token or from another origin', async () => {
    const noToken = await s.app.inject({
      method: 'POST',
      url: '/api/folders',
      headers: { cookie: adam.cookie, 'x-requested-with': 'dogear' },
      payload: { name: 'x' },
    });
    expect(noToken.statusCode).toBe(403);
    const otherOrigin = await s.app.inject({
      method: 'POST',
      url: '/api/folders',
      headers: { cookie: adam.cookie, 'x-requested-with': 'dogear', 'x-dogear-csrf': adam.csrf, origin: 'https://evil.example' },
      payload: { name: 'x' },
    });
    expect(otherOrigin.statusCode).toBe(403);
    const noHeader = await s.app.inject({
      method: 'POST',
      url: '/api/folders',
      headers: { cookie: adam.cookie, 'x-dogear-csrf': adam.csrf },
      payload: { name: 'x' },
    });
    expect(noHeader.statusCode).toBe(403);
  });

  it('sends hardened headers', async () => {
    const res = await s.app.inject({ method: 'GET', url: '/api/auth/state' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(String(res.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
    const page = await s.app.inject({ method: 'GET', url: '/' });
    const csp = String(page.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-eval');
  });

  it('locks an account after repeated failures from one address', async () => {
    for (let i = 0; i < 5; i++) {
      await s.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-requested-with': 'dogear' },
        remoteAddress: '203.0.113.9',
        payload: { username: 'jane', password: `wrong-${i}-xxxxxxxx` },
      });
    }
    const res = await s.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-requested-with': 'dogear' },
      remoteAddress: '203.0.113.9',
      payload: { username: 'jane', password: PASSWORD },
    });
    expect(res.statusCode).toBe(429);
    // Another address is unaffected.
    const ok = await s.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-requested-with': 'dogear' },
      remoteAddress: '203.0.113.10',
      payload: { username: 'jane', password: PASSWORD },
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe('notes are files', () => {
  it('creates notebooks and notes as folders and Title.md files', async () => {
    const nb = await adam.call('POST', '/api/folders', { parentId: adamRoot, name: 'Work: Projects/2026' });
    expect(nb.status).toBe(200);
    expect(nb.json.name).toBe('Work - Projects - 2026');
    expect(fs.existsSync(notePath('adam', 'Work - Projects - 2026'))).toBe(true);
    const n = await adam.call('POST', '/api/notes', { folderId: nb.json.id, title: 'Quote checklist', text: '# Quote checklist\n\n- [ ] Lead times\n' });
    expect(n.status).toBe(200);
    expect(await fsp.readFile(notePath('adam', 'Work - Projects - 2026', 'Quote checklist.md'), 'utf8')).toContain('Lead times');
    const again = await adam.call('POST', '/api/notes', { folderId: nb.json.id, title: 'Quote checklist' });
    expect(again.json.title).toBe('Quote checklist (2)');
  });

  it('renames and moves the file, rewriting relative links', async () => {
    const a = await adam.call('POST', '/api/folders', { parentId: adamRoot, name: 'A' });
    const b = await adam.call('POST', '/api/folders', { parentId: adamRoot, name: 'B' });
    const target = await adam.call('POST', '/api/notes', { folderId: a.json.id, title: 'Target', text: 'target' });
    await fsp.mkdir(notePath('adam', 'A', '_attachments'), { recursive: true });
    await fsp.writeFile(notePath('adam', 'A', '_attachments', 'pic.png'), 'png');
    const src = await adam.call('POST', '/api/notes', {
      folderId: a.json.id,
      title: 'Source',
      text: 'See [target](Target.md) and ![pic](_attachments/pic.png) and [[Target]].',
    });
    // Move Source into B: its own relative links must still point at the same files.
    const moved = await adam.call('PATCH', `/api/notes/${src.json.id}`, { folderId: b.json.id });
    expect(moved.status).toBe(200);
    await waitFor(async () => (await fsp.readFile(notePath('adam', 'B', 'Source.md'), 'utf8')).includes('../A/Target.md'), 6000, 'link rebase');
    const text = await fsp.readFile(notePath('adam', 'B', 'Source.md'), 'utf8');
    expect(text).toContain('](../A/Target.md)');
    expect(text).toContain('](../A/_attachments/pic.png)');
    expect(fs.existsSync(notePath('adam', 'A', 'Source.md'))).toBe(false);
    // Rename Target: links to it by path and by title follow.
    await adam.call('PATCH', `/api/notes/${target.json.id}`, { title: 'Target renamed' });
    await waitFor(async () => (await fsp.readFile(notePath('adam', 'B', 'Source.md'), 'utf8')).includes('[[Target renamed]]'), 6000, 'wiki rename');
    const after = await fsp.readFile(notePath('adam', 'B', 'Source.md'), 'utf8');
    expect(after).toContain('](../A/Target%20renamed.md)');
  });

  it('keeps deleted notes in the trash and restores them with the same id', async () => {
    const n = await adam.call('POST', '/api/notes', { folderId: adamRoot, title: 'Doomed', text: 'keep me' });
    const del = await adam.call('DELETE', `/api/notes/${n.json.id}`);
    expect(del.status).toBe(200);
    expect(fs.existsSync(notePath('adam', 'Doomed.md'))).toBe(false);
    const trash = await adam.call('GET', '/api/trash');
    const item = trash.json.find((t: any) => t.title === 'Doomed');
    expect(item).toBeTruthy();
    const restored = await adam.call('POST', `/api/trash/${item.id}/restore`);
    expect(restored.json.id).toBe(n.json.id);
    expect(await fsp.readFile(notePath('adam', 'Doomed.md'), 'utf8')).toBe('keep me');
  });

  it('notices files added, edited and deleted outside DogEar', async () => {
    await fsp.writeFile(notePath('adam', 'From SMB.md'), 'written over the network #smb');
    let note: any;
    await waitFor(async () => {
      const r = await adam.call('GET', '/api/sync');
      note = r.json.notes.find((x: any) => x.title === 'From SMB');
      return !!note;
    }, 8000, 'external add');
    expect(note.tags).toContain('smb');
    await fsp.rm(notePath('adam', 'From SMB.md'));
    await waitFor(async () => {
      const t = await adam.call('GET', '/api/trash');
      return t.json.some((x: any) => x.title === 'From SMB' && x.origin === 'external');
    }, 9000, 'external delete');
    const t = await adam.call('GET', '/api/trash');
    const item = t.json.find((x: any) => x.title === 'From SMB');
    const text = await adam.call('GET', `/api/trash/${item.id}/text`);
    expect(text.json.text).toBe('written over the network #smb');
  });

  it('reads a Joplin export: notebooks, front matter dates and tags, and its _resources folder', async () => {
    await fsp.mkdir(notePath('adam', 'Work Notebook', 'Sub book'), { recursive: true });
    await fsp.mkdir(notePath('adam', '_resources'), { recursive: true });
    await fsp.writeFile(notePath('adam', '_resources', '8f3a2c.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    await fsp.writeFile(notePath('adam', '_resources', 'unrelated.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    await fsp.writeFile(
      notePath('adam', 'Work Notebook', 'Meeting notes.md'),
      '---\ntitle: Meeting notes\nupdated: 2025-11-02 14:01:22Z\ncreated: 2025-10-30 09:12:00Z\ntags:\n  - meetings\n  - acme\n---\n\n' +
        '![plan](../_resources/8f3a2c.png)\n\nSee [the follow-up](Sub%20book/Follow%20up.md).\n',
    );
    await fsp.writeFile(
      notePath('adam', 'Work Notebook', 'Sub book', 'Follow up.md'),
      '---\ntitle: Follow up\ntags: [acme]\n---\nBack to [Meeting notes](../Meeting%20notes.md).\n',
    );
    let sync: any;
    await waitFor(async () => {
      sync = (await adam.call('GET', '/api/sync')).json;
      return ['Meeting notes', 'Follow up'].every((t) => sync.notes.some((n: any) => n.title === t));
    }, 8000, 'Joplin notes indexed');
    const meeting = sync.notes.find((n: any) => n.title === 'Meeting notes');
    expect(meeting.path).toBe('Work Notebook/Meeting notes.md');
    expect(meeting.createdMs).toBe(Date.parse('2025-10-30T09:12:00Z'));
    expect(meeting.updatedMs).toBe(Date.parse('2025-11-02T14:01:22Z'));
    expect(meeting.tags).toEqual(expect.arrayContaining(['meetings', 'acme']));
    expect(sync.folders.some((f: any) => f.path === 'Work Notebook/Sub book')).toBe(true);
    const backlinks = await adam.call('GET', `/api/notes/${meeting.id}/backlinks`);
    expect(backlinks.json.map((b: any) => b.title)).toEqual(['Follow up']);

    // Resources are private until a note that uses them is shared, and then only those.
    const image = `/api/files/${meeting.spaceId}/_resources/8f3a2c.png`;
    expect((await adam.call('GET', image)).status).toBe(200);
    expect((await jane.call('GET', image)).status).toBe(404);
    const notebook = sync.folders.find((f: any) => f.path === 'Work Notebook');
    const janeId = sync.people.find((u: any) => u.username === 'jane').id;
    expect((await adam.call('PUT', `/api/folders/${notebook.id}/shares/${janeId}`, { permission: 'read' })).status).toBe(200);
    expect((await jane.call('GET', image)).status).toBe(200);
    expect((await jane.call('GET', `/api/files/${meeting.spaceId}/_resources/unrelated.png`)).status).toBe(404);
    expect((await adam.call('DELETE', `/api/folders/${notebook.id}/shares/${janeId}`)).status).toBe(200);
    expect((await jane.call('GET', image)).status).toBe(404);
  });

  it('searches note text', async () => {
    await adam.call('POST', '/api/notes', { folderId: adamRoot, title: 'Motor starters', text: 'NEMA size 1 starter with overload relay' });
    const r = await adam.call('GET', '/api/search?q=overl');
    expect(r.json.length).toBeGreaterThan(0);
    expect(r.json[0].title).toBe('Motor starters');
    const none = await jane.call('GET', '/api/search?q=overload');
    expect(none.json.length).toBe(0);
  });
});

describe('live editing and sharing', () => {
  it('syncs edits between two people and writes them to disk', async () => {
    const nb = await adam.call('POST', '/api/folders', { parentId: adamRoot, name: 'Household' });
    const me = await jane.call('GET', '/api/me');
    const share = await adam.call('PUT', `/api/folders/${nb.json.id}/shares/${me.json.id}`, { permission: 'write' });
    expect(share.status).toBe(200);
    const n = await adam.call('POST', '/api/notes', { folderId: nb.json.id, title: 'Groceries', text: 'milk\n' });

    const sync = await jane.call('GET', '/api/sync');
    expect(sync.json.notes.some((x: any) => x.id === n.json.id)).toBe(true);

    const a = connect(s, adam, n.json.id);
    const j = connect(s, jane, n.json.id);
    await Promise.all([a.synced, j.synced]);
    expect(j.text()).toBe('milk\n');
    a.doc.getText('content').insert(5, 'eggs\n');
    j.doc.getText('content').insert(0, 'coffee\n');
    await waitFor(() => a.text() === j.text() && a.text().includes('eggs') && a.text().includes('coffee'), 5000, 'convergence');
    await waitFor(async () => (await fsp.readFile(notePath('adam', 'Household', 'Groceries.md'), 'utf8')) === a.text(), 9000, 'disk write');

    // Someone edits the file on disk while both are editing: it merges in.
    const onDisk = await fsp.readFile(notePath('adam', 'Household', 'Groceries.md'), 'utf8');
    await fsp.writeFile(notePath('adam', 'Household', 'Groceries.md'), `${onDisk}bread\n`);
    await waitFor(() => a.text().includes('bread') && j.text().includes('bread'), 8000, 'external merge');
    expect(a.text().match(/milk/g)?.length).toBe(1);

    // Read-only: Jane's edits no longer reach anyone.
    await adam.call('PUT', `/api/folders/${nb.json.id}/shares/${me.json.id}`, { permission: 'read' });
    await waitFor(() => j.events.closed === 'access-changed' || j.provider.isSynced === false, 4000, 'downgrade').catch(() => undefined);
    a.destroy();
    j.destroy();
    const j2 = connect(s, jane, n.json.id);
    await j2.synced;
    const before = j2.text();
    j2.doc.getText('content').insert(0, 'HACK ');
    await new Promise((r) => setTimeout(r, 2500));
    expect(await fsp.readFile(notePath('adam', 'Household', 'Groceries.md'), 'utf8')).toBe(before);
    j2.destroy();

    // Unshared: Jane can't open it at all.
    await adam.call('DELETE', `/api/folders/${nb.json.id}/shares/${me.json.id}`);
    const j3 = connect(s, jane, n.json.id);
    await waitFor(() => !!j3.events.denied, 4000, 'denied');
    j3.destroy();
    const r = await jane.call('GET', `/api/notes/${n.json.id}`);
    expect(r.status).toBe(404);
  });

  it('does not duplicate text when a client reconnects after the server reloads the note', async () => {
    const n = await adam.call('POST', '/api/notes', { folderId: adamRoot, title: 'Reconnect', text: 'one two three' });
    const a = connect(s, adam, n.json.id);
    await a.synced;
    a.destroy();
    await new Promise((r) => setTimeout(r, 600));
    // The note is unloaded now. Keep editing the same Y.Doc offline, then reconnect it.
    const doc = a.doc;
    doc.getText('content').insert(doc.getText('content').length, ' four');
    const b = connect(s, adam, n.json.id);
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(doc));
    await b.synced;
    await waitFor(async () => (await fsp.readFile(notePath('adam', 'Reconnect.md'), 'utf8')) === 'one two three four', 9000, 'offline edit saved');
    expect(b.text()).toBe('one two three four');
    b.destroy();
  });

  it('accepts notes created offline and syncs offline edits over HTTP', async () => {
    const offline = new Y.Doc();
    offline.getText('content').insert(0, 'written on the train');
    const id = 'offlinenote12345';
    const res = await adam.call('POST', '/api/notes', {
      id,
      folderId: adamRoot,
      title: 'Train notes',
      state: Buffer.from(Y.encodeStateAsUpdate(offline)).toString('base64'),
    });
    expect(res.status).toBe(200);
    expect(await fsp.readFile(notePath('adam', 'Train notes.md'), 'utf8')).toBe('written on the train');
    // More offline edits, pushed through /api/ysync.
    offline.getText('content').insert(offline.getText('content').length, ' (and the bus)');
    const sync = await adam.call('POST', '/api/ysync', {
      items: [{ id, sv: Buffer.from(Y.encodeStateVector(offline)).toString('base64'), update: Buffer.from(Y.encodeStateAsUpdate(offline)).toString('base64') }],
    });
    expect(sync.json.items[0].error).toBeUndefined();
    Y.applyUpdate(offline, Buffer.from(sync.json.items[0].update, 'base64'));
    expect(offline.getText('content').toString()).toBe('written on the train (and the bus)');
    await waitFor(async () => (await fsp.readFile(notePath('adam', 'Train notes.md'), 'utf8')) === 'written on the train (and the bus)', 6000, 'ysync write');

    // The Android app sends its whole state and takes the whole merged state and text back.
    const phone = new Y.Doc();
    Y.applyUpdate(phone, Y.encodeStateAsUpdate(offline));
    phone.getText('content').insert(0, 'Notes: ');
    const full = await adam.call('POST', '/api/ysync', { items: [{ id, update: Buffer.from(Y.encodeStateAsUpdate(phone)).toString('base64'), full: true }] });
    const item = full.json.items[0];
    expect(item.text).toBe('Notes: written on the train (and the bus)');
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, Buffer.from(item.update, 'base64'));
    expect(fresh.getText('content').toString()).toBe(item.text);
    // Asking without sending anything gets the same.
    const again = await adam.call('POST', '/api/ysync', { items: [{ id, full: true }] });
    expect(again.json.items[0].text).toBe(item.text);
  });

  it('serves attachments only to people who can see the note', async () => {
    const n = await adam.call('POST', '/api/notes', { folderId: adamRoot, title: 'With image' });
    const boundary = '----dogear';
    const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="my photo.png"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--${boundary}--\r\n`;
    const up = await s.app.inject({
      method: 'POST',
      url: `/api/notes/${n.json.id}/attachments`,
      headers: { cookie: adam.cookie, 'x-requested-with': 'dogear', 'x-dogear-csrf': adam.csrf, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(up.statusCode).toBe(200);
    expect(up.json().url).toBe('_attachments/my-photo.png');
    const me = await adam.call('GET', '/api/me');
    const own = await adam.call('GET', `/api/files/${me.json.id}/${up.json().path}`);
    expect(own.status).toBe(200);
    expect(String(own.headers['content-security-policy'])).toContain('sandbox');
    const other = await jane.call('GET', `/api/files/${me.json.id}/${up.json().path}`);
    expect(other.status).toBe(404);
    const traversal = await adam.call('GET', `/api/files/${me.json.id}/../jane/x.md`);
    expect([400, 404]).toContain(traversal.status);
  });
});

describe('two-step sign-in', () => {
  it('enrolls, demands a code, and refuses a replayed code', async () => {
    const begin = await jane.call('POST', '/api/me/totp/begin');
    expect(begin.status).toBe(200);
    const totp = new TOTP({ secret: Secret.fromBase32(begin.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
    const enable = await jane.call('POST', '/api/me/totp/enable', { code: totp.generate({ timestamp: Date.now() - 30_000 }) });
    expect(enable.status).toBe(200);
    expect(enable.json.recoveryCodes).toHaveLength(10);

    const step1 = await s.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-requested-with': 'dogear' },
      payload: { username: 'jane', password: PASSWORD },
    });
    expect(step1.json().next).toBe('mfa');
    const cookie = String(step1.headers['set-cookie']).split(';')[0];
    const csrf = step1.json().csrf;
    // The session can't be used for anything else yet.
    const blocked = await s.app.inject({ method: 'GET', url: '/api/sync', headers: { cookie } });
    expect(blocked.statusCode).toBe(401);
    const code = totp.generate();
    const step2 = await s.app.inject({
      method: 'POST',
      url: '/api/auth/mfa',
      headers: { cookie, 'x-requested-with': 'dogear', 'x-dogear-csrf': csrf },
      payload: { code },
    });
    expect(step2.statusCode).toBe(200);
    expect(step2.json().next).toBe('done');

    // Same code again, in a fresh sign-in: refused.
    const again = await s.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-requested-with': 'dogear' },
      payload: { username: 'jane', password: PASSWORD },
    });
    const cookie2 = String(again.headers['set-cookie']).split(';')[0];
    const replay = await s.app.inject({
      method: 'POST',
      url: '/api/auth/mfa',
      headers: { cookie: cookie2, 'x-requested-with': 'dogear', 'x-dogear-csrf': again.json().csrf },
      payload: { code },
    });
    expect(replay.statusCode).toBe(401);
    // A recovery code works once.
    const rc = enable.json.recoveryCodes[0];
    const viaRecovery = await s.app.inject({
      method: 'POST',
      url: '/api/auth/mfa',
      headers: { cookie: cookie2, 'x-requested-with': 'dogear', 'x-dogear-csrf': again.json().csrf },
      payload: { code: rc, recovery: true },
    });
    expect(viaRecovery.statusCode).toBe(200);
    expect(viaRecovery.json().recoveryCodesLeft).toBe(9);
  });
});

describe('admin settings', () => {
  it('can require two-step sign-in for everyone, once the admin uses it', async () => {
    const early = await adam.call('PATCH', '/api/admin/settings', { require2fa: true });
    expect(early.status).toBe(400);
    const begin = await adam.call('POST', '/api/me/totp/begin');
    const totp = new TOTP({ secret: Secret.fromBase32(begin.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
    expect((await adam.call('POST', '/api/me/totp/enable', { code: totp.generate() })).status).toBe(200);
    const on = await adam.call('PATCH', '/api/admin/settings', { require2fa: true });
    expect(on.json.require2fa).toBe(true);
    expect((await adam.call('GET', '/api/auth/state')).json.require2fa).toBe(true);

    // Someone new joins: they must set up a code before they can open anything.
    const invite = await adam.call('POST', '/api/admin/users', { username: 'kim', displayName: 'Kim' });
    expect(invite.status).toBe(200);
    const token = String(invite.json.link).split('#')[1];
    const joined = await s.app.inject({
      method: 'POST',
      url: '/api/invite',
      headers: { 'x-requested-with': 'dogear', origin: s.origin, host: `127.0.0.1:${s.port}` },
      payload: { token, password: 'kims-long-password-1' },
    });
    expect(joined.json().next).toBe('enroll');
    const cookie = String(joined.headers['set-cookie']).split(';')[0];
    const blocked = await s.app.inject({ method: 'GET', url: '/api/sync', headers: { cookie } });
    expect(blocked.statusCode).toBe(403);

    const off = await adam.call('PATCH', '/api/admin/settings', { require2fa: false });
    expect(off.json.require2fa).toBe(false);
  });
});
