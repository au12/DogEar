import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type TestServer, login, makeServer, waitFor } from './helpers.js';
import { parseJoplinItem, rewriteJoplinLinks } from '../src/joplin.js';

let s: TestServer;
let adam: Client;
let jane: Client;

beforeAll(async () => {
  s = await makeServer({ watch: true });
  adam = await login(s, 'adam');
  jane = await login(s, 'jane');
});

afterAll(async () => {
  await s.close();
});

const jid = () => crypto.randomBytes(16).toString('hex');
const iso = (ms: number) => new Date(ms).toISOString();

/** Joplin's serialization of an item (title, body, then the details). */
function item(props: Record<string, string | number>, title?: string, body?: string): string {
  const parts: string[] = [];
  if (title !== undefined) parts.push(title);
  if (body) parts.push(body);
  parts.push(Object.entries(props).map(([k, v]) => `${k}: ${v}`).join('\n'));
  return parts.join('\n\n');
}

function note(id: string, parent: string, title: string, body: string, extra: Record<string, string | number> = {}) {
  return item({ id, parent_id: parent, created_time: iso(1_700_000_000_000), updated_time: iso(1_700_000_500_000), is_todo: 0, encryption_applied: 0, ...extra, type_: 1 }, title, body);
}
const folder = (id: string, parent: string, title: string) => item({ id, parent_id: parent, created_time: iso(1_700_000_000_000), encryption_applied: 0, type_: 2 }, title);

/** A plain ustar archive, like the .jex files Joplin writes. */
function tar(entries: Array<{ name: string; data: string | Buffer }>): Buffer {
  const out: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const h = Buffer.alloc(512);
    h.write(e.name, 0, 100, 'utf8');
    h.write('0000644\0', 100, 'ascii');
    h.write('0000000\0', 108, 'ascii');
    h.write('0000000\0', 116, 'ascii');
    h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
    h.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 'ascii');
    h.write('        ', 148, 'ascii');
    h.write('0', 156, 'ascii');
    h.write('ustar\0', 257, 'ascii');
    h.write('00', 263, 'ascii');
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
    out.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  out.push(Buffer.alloc(1024));
  return Buffer.concat(out);
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

describe('Joplin item format', () => {
  it('reads titles, bodies and details the way Joplin writes them', () => {
    const id = jid();
    expect(parseJoplinItem(item({ id, type_: 2 }, 'Work'))).toMatchObject({ id, type: 2, title: 'Work', body: '' });
    const n = parseJoplinItem(item({ id, type_: 1 }, 'Title', 'line one\n\nline two\n'));
    expect(n).toMatchObject({ title: 'Title', body: 'line one\n\nline two\n' });
    expect(parseJoplinItem(item({ id, type_: 1 }, '', 'no title'))).toMatchObject({ title: '', body: 'no title' });
    expect(parseJoplinItem(item({ id, note_id: jid(), tag_id: jid(), type_: 6 }))).toMatchObject({ type: 6, title: '' });
    expect(parseJoplinItem('Just a note\n\nwith: colons in the body')).toBeNull();
  });

  it('rewrites links to notes and attachments, keeping anchors', () => {
    const [a, b, missing] = [jid(), jid(), jid()];
    const target = (id: string) => ({ [a]: 'Work/Other note.md', [b]: '_resources/plan.png' })[id];
    const text = `See [other](:/${a}#part-two), ![plan](:/${b}) and <img src=":/${b}" width="300">.\n\n[ref]: :/${a}\n[gone](:/${missing})`;
    const out = rewriteJoplinLinks(text, 'Work/Notes/This.md', target);
    expect(out.text).toContain('[other](../Other%20note.md#part-two)');
    expect(out.text).toContain('![plan](../../_resources/plan.png)');
    expect(out.text).toContain('<img src="../../_resources/plan.png" width="300">');
    expect(out.text).toContain('[ref]: ../Other%20note.md');
    expect(out.text).toContain(`[gone](:/${missing})`);
    expect(out.unresolved).toBe(true);
  });
});

describe('converting Joplin data', () => {
  it('turns a copied sync folder into notebooks and notes named after their titles', async () => {
    const dir = path.join(s.config.notesDir, 'adam', 'Joplin sync');
    await fsp.mkdir(path.join(dir, '.resource'), { recursive: true });
    await fsp.mkdir(path.join(dir, '.sync'), { recursive: true });
    await fsp.mkdir(path.join(dir, 'locks'), { recursive: true });
    await fsp.mkdir(path.join(dir, 'temp'), { recursive: true });
    await fsp.writeFile(path.join(dir, '.sync', 'version.txt'), '3');
    await fsp.writeFile(path.join(dir, 'info.json'), '{"version":3}');

    const [work, customers, meeting, follow, dupe, odd, secret, binned, todo, plan, tag] = Array.from({ length: 11 }, jid);
    const created = Date.parse('2024-03-01T10:00:00Z');
    const updated = Date.parse('2024-03-02T11:30:00Z');
    const files: Record<string, string> = {
      [work]: folder(work, '', 'Work'),
      [customers]: folder(customers, work, 'Customers'),
      [meeting]: note(meeting, work, 'Meeting notes', `![plan](:/${plan})\n\nNext: [the follow-up](:/${follow}).`, {
        user_created_time: iso(created),
        user_updated_time: iso(updated),
      }),
      [follow]: note(follow, customers, 'Follow up', `Back to [Meeting notes](:/${meeting}).`),
      [dupe]: note(dupe, work, 'Meeting notes', 'A second note with the same title.', { user_created_time: iso(created + 86_400_000) }),
      [odd]: note(odd, '', 'A/B: test?', 'Odd characters in the title.'),
      [secret]: item({ id: secret, parent_id: work, encryption_applied: 1, encryption_cipher_text: 'JED01…', type_: 1 }, ''),
      [binned]: note(binned, work, 'Old idea', 'In the trash.', { deleted_time: 1_700_000_900_000 }),
      [todo]: note(todo, work, 'Order parts', 'Two contactors.', { is_todo: 1, todo_completed: 1_700_000_800_000 }),
      [plan]: item({ id: plan, mime: 'image/png', filename: '', file_extension: 'png', encryption_blob_encrypted: 0, size: PNG.length, type_: 4 }, 'plan.png'),
      [tag]: item({ id: tag, type_: 5 }, 'Acme Corp'),
    };
    const link = jid();
    files[link] = item({ id: link, note_id: meeting, tag_id: tag, type_: 6 });
    await fsp.writeFile(path.join(dir, '.resource', plan), PNG);
    for (const [id, text] of Object.entries(files)) await fsp.writeFile(path.join(dir, `${id}.md`), text);

    let sync: any;
    await waitFor(async () => {
      sync = (await adam.call('GET', '/api/sync')).json;
      return sync.notes.some((n: any) => n.path === 'Joplin sync/Work/Customers/Follow up.md');
    }, 20_000, 'converted notes');

    const read = (...p: string[]) => fsp.readFile(path.join(dir, ...p), 'utf8');
    const meetingText = await read('Work', 'Meeting notes.md');
    expect(meetingText).toContain('created: 2024-03-01 10:00:00Z');
    expect(meetingText).toContain('updated: 2024-03-02 11:30:00Z');
    expect(meetingText).toContain('  - Acme Corp');
    expect(meetingText).toContain('![plan](../_resources/plan.png)');
    expect(meetingText).toContain('[the follow-up](Customers/Follow%20up.md)');
    expect(await read('Work', 'Customers', 'Follow up.md')).toContain('[Meeting notes](../Meeting%20notes.md)');
    expect(await read('Work', 'Meeting notes (2).md')).toContain('A second note');
    expect(await read('A - B - test.md')).toContain('Odd characters');
    expect(await read('Work', 'Order parts.md')).toContain('completed?: yes');
    expect(fs.readFileSync(path.join(dir, '_resources', 'plan.png'))).toEqual(PNG);

    // Joplin's own files are kept, out of sight, and never became notes.
    const left = await fsp.readdir(dir);
    expect(left.filter((n) => /^[0-9a-f]{32}\.md$/.test(n))).toEqual([]);
    expect(left).not.toContain('locks');
    expect(left).not.toContain('info.json');
    const kept = await fsp.readdir(path.join(s.config.notesDir, 'adam', '.joplin-import'));
    const stamp = kept.find((k) => k !== 'map.json')!;
    expect(fs.existsSync(path.join(s.config.notesDir, 'adam', '.joplin-import', stamp, 'Joplin sync', `${meeting}.md`))).toBe(true);
    expect(sync.notes.some((n: any) => /^[0-9a-f]{32}$/.test(n.title))).toBe(false);
    expect(sync.notes.some((n: any) => n.title === 'Old idea')).toBe(false);

    const m = sync.notes.find((n: any) => n.path === 'Joplin sync/Work/Meeting notes.md');
    expect(m.createdMs).toBe(created);
    expect(m.updatedMs).toBe(updated);
    expect(m.tags).toContain('acme-corp');
    const backlinks = await adam.call('GET', `/api/notes/${m.id}/backlinks`);
    expect(backlinks.json.map((b: any) => b.title)).toEqual(['Follow up']);
    const image = await adam.call('GET', `/api/files/${m.spaceId}/${encodeURI('Joplin sync/_resources/plan.png')}`);
    expect(image.status).toBe(200);
    await waitFor(async () => {
      const f = (await adam.call('GET', '/api/sync')).json.folders;
      return !f.some((x: any) => x.path === 'Joplin sync/locks' || x.path === 'Joplin sync/temp');
    }, 8000, 'Joplin bookkeeping folders gone');
  });

  it('converts a .jex export dropped into the folder, once', async () => {
    const [recipes, sauce, photo] = [jid(), jid(), jid()];
    const jex = tar([
      { name: `${recipes}.md`, data: folder(recipes, '', 'Recipes') },
      { name: `${sauce}.md`, data: note(sauce, recipes, 'Sunday sauce', `Brown the meat first.\n\n![pot](:/${photo})`) },
      { name: `${photo}.md`, data: item({ id: photo, mime: 'image/jpeg', filename: 'IMG 2041.JPG', file_extension: 'jpg', type_: 4 }, 'IMG 2041.JPG') },
      { name: `resources/${photo}.jpg`, data: PNG },
    ]);
    const root = path.join(s.config.notesDir, 'jane');
    await fsp.writeFile(path.join(root, 'Joplin backup.jex'), jex);

    await waitFor(async () => {
      const notes = (await jane.call('GET', '/api/sync')).json.notes;
      return notes.some((n: any) => n.path === 'Recipes/Sunday sauce.md');
    }, 20_000, 'converted .jex');
    const text = await fsp.readFile(path.join(root, 'Recipes', 'Sunday sauce.md'), 'utf8');
    expect(text).toContain('![pot](../_resources/IMG-2041.jpg)');
    expect(fs.existsSync(path.join(root, '_resources', 'IMG-2041.jpg'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'Joplin backup.jex'))).toBe(false);

    // The same export again changes nothing.
    await fsp.writeFile(path.join(root, 'Joplin backup again.jex'), jex);
    await waitFor(() => !fs.existsSync(path.join(root, 'Joplin backup again.jex')), 20_000, 'second .jex handled');
    await new Promise((r) => setTimeout(r, 500));
    const notes = (await jane.call('GET', '/api/sync')).json.notes.filter((n: any) => n.title.startsWith('Sunday sauce'));
    expect(notes).toHaveLength(1);
    expect(fs.existsSync(path.join(root, 'Recipes', 'Sunday sauce (2).md'))).toBe(false);
  });

  it('waits for an attachment that is still being copied', async () => {
    const dir = path.join(s.config.notesDir, 'adam', 'Slow copy');
    await fsp.mkdir(path.join(dir, '.resource'), { recursive: true });
    const [n, r] = [jid(), jid()];
    const full = Buffer.alloc(4096, 7);
    await fsp.writeFile(path.join(dir, '.resource', r), full.subarray(0, 100));
    await fsp.writeFile(path.join(dir, `${r}.md`), item({ id: r, mime: 'application/pdf', file_extension: 'pdf', size: full.length, type_: 4 }, 'manual.pdf'));
    await fsp.writeFile(path.join(dir, `${n}.md`), note(n, '', 'Manual', `[manual](:/${r})`));
    await new Promise((res) => setTimeout(res, 3000));
    expect(fs.existsSync(path.join(dir, `${n}.md`))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'Manual.md'))).toBe(false);

    await fsp.writeFile(path.join(dir, '.resource', r), full);
    await waitFor(() => fs.existsSync(path.join(dir, 'Manual.md')), 15_000, 'converted after the copy finished');
    expect(fs.readFileSync(path.join(dir, '_resources', 'manual.pdf'))).toEqual(full);
    expect(await fsp.readFile(path.join(dir, 'Manual.md'), 'utf8')).toContain('[manual](_resources/manual.pdf)');
  });

  it('puts aside a .jex that is not a Joplin export, instead of trying it forever', async () => {
    const root = path.join(s.config.notesDir, 'jane');
    await fsp.writeFile(path.join(root, 'not really.jex'), crypto.randomBytes(3000));
    await waitFor(() => !fs.existsSync(path.join(root, 'not really.jex')), 15_000, 'bad .jex moved');
    const stamps = (await fsp.readdir(path.join(root, '.joplin-import'))).filter((d) => d !== 'map.json');
    const aside = stamps.some((st) => fs.existsSync(path.join(root, '.joplin-import', st, 'unreadable', 'not really.jex')));
    expect(aside).toBe(true);
  });
});

