import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from './app.js';
import { publicOrigin, requireAdmin } from './app.js';
import { USERNAME_RE, audit, createOneTimeToken, pickColor } from './auth.js';
import { getSetting, setSetting } from './db.js';
import type { UserRow } from './store.js';
import { HttpError, clampStr } from './util.js';

const INVITE_TTL = 7 * 86_400_000;
const RESET_TTL = 2 * 86_400_000;

export async function registerAdminRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, store, config } = deps;

  const admins = () => (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0").get() as { n: number }).n;

  const dto = (u: UserRow) => {
    const seen = db.prepare("SELECT MAX(last_seen_ms) AS t FROM sessions WHERE user_id = ? AND kind = 'full'").get(u.id) as { t: number | null };
    const pending = db
      .prepare("SELECT kind, expires_ms FROM tokens WHERE user_id = ? AND used_ms IS NULL AND expires_ms > ? ORDER BY created_ms DESC LIMIT 1")
      .get(u.id, Date.now()) as { kind: string; expires_ms: number } | undefined;
    const notes = (db.prepare('SELECT COUNT(*) AS n FROM notes WHERE space_id = ? AND deleted = 0').get(u.id) as { n: number }).n;
    return {
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      role: u.role,
      color: u.color,
      disabled: !!u.disabled,
      totpEnabled: !!u.totp_enabled,
      hasPassword: !!u.password_hash,
      createdMs: u.created_ms,
      lastSeenMs: seen.t,
      pending: pending ? { kind: pending.kind, expiresMs: pending.expires_ms } : null,
      notes,
    };
  };

  app.get('/api/admin/users', async (req) => {
    requireAdmin(req);
    return store.users().map(dto);
  });

  app.post('/api/admin/users', async (req) => {
    const { user: admin } = requireAdmin(req);
    const b = (req.body ?? {}) as { username?: string; displayName?: string; role?: string };
    const username = clampStr(b.username, 32).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) throw new HttpError(400, 'Usernames are 2–32 lowercase letters, numbers, - or _');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'That username is taken');
    const role = b.role === 'admin' ? 'admin' : 'user';
    const displayName = clampStr(b.displayName, 60).trim() || username;
    const now = Date.now();
    const info = db
      .prepare('INSERT INTO users (username, display_name, role, password_hash, color, created_ms, updated_ms) VALUES (?, ?, ?, NULL, ?, ?, ?)')
      .run(username, displayName, role, pickColor(db), now, now);
    const id = Number(info.lastInsertRowid);
    const existed = fs.existsSync(path.join(config.notesDir, username));
    await store.ensureSpace(id);
    // A folder already named after the user (an export copied in beforehand) becomes their notes.
    await deps.indexer.scanSpace(id);
    const token = createOneTimeToken(db, 'invite', id, INVITE_TTL);
    audit(db, 'user.created', { userId: admin.id, username: admin.username, ip: req.ip, detail: username });
    return { user: dto(store.user(id)!), link: `${publicOrigin(req, config)}/invite#${token}`, adoptedFolder: existed };
  });

  app.patch<{ Params: { id: string } }>('/api/admin/users/:id', async (req) => {
    const { user: admin } = requireAdmin(req);
    const target = store.user(Number(req.params.id));
    if (!target) throw new HttpError(404, 'No such person');
    const b = (req.body ?? {}) as { displayName?: string; role?: string; disabled?: boolean };
    if (b.displayName !== undefined) {
      const name = clampStr(b.displayName, 60).trim();
      if (!name) throw new HttpError(400, 'Enter a name');
      db.prepare('UPDATE users SET display_name = ?, updated_ms = ? WHERE id = ?').run(name, Date.now(), target.id);
    }
    const losingAdmin = (b.role === 'user' && target.role === 'admin') || (b.disabled === true && target.role === 'admin' && !target.disabled);
    if (losingAdmin && admins() <= 1) throw new HttpError(400, 'DogEar needs at least one admin');
    if (b.role === 'admin' || b.role === 'user') db.prepare('UPDATE users SET role = ?, updated_ms = ? WHERE id = ?').run(b.role, Date.now(), target.id);
    if (typeof b.disabled === 'boolean') {
      if (target.id === admin.id && b.disabled) throw new HttpError(400, "You can't disable yourself");
      db.prepare('UPDATE users SET disabled = ?, updated_ms = ? WHERE id = ?').run(b.disabled ? 1 : 0, Date.now(), target.id);
      if (b.disabled) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
        deps.live.closeUser(target.id);
      }
      audit(db, b.disabled ? 'user.disabled' : 'user.enabled', { userId: admin.id, username: admin.username, ip: req.ip, detail: target.username });
    }
    return dto(store.user(target.id)!);
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/link', async (req) => {
    const { user: admin } = requireAdmin(req);
    const target = store.user(Number(req.params.id));
    if (!target) throw new HttpError(404, 'No such person');
    const kind = target.password_hash ? 'reset' : 'invite';
    const token = createOneTimeToken(db, kind, target.id, kind === 'invite' ? INVITE_TTL : RESET_TTL);
    audit(db, kind === 'invite' ? 'user.invite-link' : 'user.reset-link', { userId: admin.id, username: admin.username, ip: req.ip, detail: target.username });
    return { kind, link: `${publicOrigin(req, config)}/invite#${token}`, expiresMs: Date.now() + (kind === 'invite' ? INVITE_TTL : RESET_TTL) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/reset-2fa', async (req) => {
    const { user: admin } = requireAdmin(req);
    const target = store.user(Number(req.params.id));
    if (!target) throw new HttpError(404, 'No such person');
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = 0, updated_ms = ? WHERE id = ?').run(Date.now(), target.id);
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(target.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    deps.live.closeUser(target.id);
    audit(db, '2fa.reset-by-admin', { userId: admin.id, username: admin.username, ip: req.ip, detail: target.username });
    return dto(store.user(target.id)!);
  });

  app.delete<{ Params: { id: string } }>('/api/admin/users/:id', async (req) => {
    const { user: admin } = requireAdmin(req);
    const target = store.user(Number(req.params.id));
    if (!target) throw new HttpError(404, 'No such person');
    if (target.id === admin.id) throw new HttpError(400, "You can't remove yourself");
    if (target.role === 'admin' && admins() <= 1) throw new HttpError(400, 'DogEar needs at least one admin');
    const grantees = (db.prepare('SELECT DISTINCT s.user_id AS id FROM shares s JOIN folders f ON f.id = s.folder_id WHERE f.space_id = ?').all(target.id) as Array<{ id: number }>).map((r) => r.id);
    deps.live.closeUser(target.id);
    db.transaction(() => {
      const ids = (db.prepare('SELECT id FROM notes WHERE space_id = ?').all(target.id) as Array<{ id: string }>).map((r) => r.id);
      for (const id of ids) {
        db.prepare('DELETE FROM ydocs WHERE note_id = ?').run(id);
        db.prepare('DELETE FROM history WHERE note_id = ?').run(id);
        db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(id);
        db.prepare('DELETE FROM note_links WHERE note_id = ?').run(id);
      }
      db.prepare('DELETE FROM notes_fts WHERE rowid IN (SELECT rowid FROM notes WHERE space_id = ?)').run(target.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
    })();
    if (grantees.length) store.bumpEpoch(grantees);
    audit(db, 'user.removed', { userId: admin.id, username: admin.username, ip: req.ip, detail: target.username });
    // The files stay where they are.
    return { ok: true, folder: path.join(config.notesDir, target.username) };
  });

  app.get('/api/admin/settings', async (req) => {
    requireAdmin(req);
    return { require2fa: getSetting(db, 'require2fa', false) };
  });

  app.patch('/api/admin/settings', async (req) => {
    const { user: admin } = requireAdmin(req);
    const b = (req.body ?? {}) as { require2fa?: boolean };
    if (typeof b.require2fa === 'boolean') {
      if (b.require2fa && !store.user(admin.id)!.totp_enabled) throw new HttpError(400, 'Turn on two-step sign-in for yourself first');
      setSetting(db, 'require2fa', b.require2fa);
      audit(db, b.require2fa ? 'settings.require2fa.on' : 'settings.require2fa.off', { userId: admin.id, username: admin.username, ip: req.ip });
    }
    return { require2fa: getSetting(db, 'require2fa', false) };
  });

  app.get<{ Querystring: { before?: string } }>('/api/admin/audit', async (req) => {
    requireAdmin(req);
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    return db
      .prepare('SELECT id, ts_ms AS tsMs, user_id AS userId, username, ip, event, detail FROM audit WHERE id < ? ORDER BY id DESC LIMIT 100')
      .all(before);
  });

  app.post('/api/admin/rescan', async (req) => {
    const { user: admin } = requireAdmin(req);
    const out: Record<string, unknown> = {};
    for (const u of store.users()) out[u.username] = await deps.indexer.scanSpace(u.id);
    audit(db, 'rescan', { userId: admin.id, username: admin.username, ip: req.ip });
    return out;
  });
}
