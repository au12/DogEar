import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { backupDb, currentRev, openDb } from './db.js';
import { Store } from './store.js';
import { Collab } from './collab.js';
import { Indexer } from './indexer.js';
import { Hub } from './events.js';
import { type AppDeps, attachCollab, buildApp } from './app.js';
import { audit, hashPassword, loadSecretKey, passwordProblem, pickColor, pruneAudit, pruneSessions, pruneThrottle, USERNAME_RE } from './auth.js';
import { setUmask } from './fsutil.js';

function setupCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(12)) s += alphabet[b % alphabet.length];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

async function main(): Promise<void> {
  const umask = process.umask();
  setUmask(umask);
  fs.mkdirSync(config.configDir, { recursive: true });
  fs.mkdirSync(config.notesDir, { recursive: true });
  loadSecretKey(config.configDir);
  const db = openDb(path.join(config.configDir, 'dogear.db'));

  const hub = new Hub(() => currentRev(db));
  const store = new Store(db, config.notesDir);
  const log = {
    info: (o: unknown, m?: string) => console.log(m ?? '', o instanceof Error ? o.message : ''),
    warn: (o: unknown, m?: string) => console.warn(m ?? '', (o as { err?: Error })?.err?.message ?? ''),
    error: (o: unknown, m?: string) => console.error(m ?? '', (o as { err?: Error })?.err ?? o),
  };
  const collab = new Collab(store, db, log, (ctx, noteId) => {
    const { access } = store.requireNote(ctx.userId as number, noteId, 'read');
    return { readOnly: access === 'read' };
  });
  store.hooks.spaceChanged = (spaceId) => hub.notify(store.audience(spaceId));
  store.hooks.accessChanged = (ids) => hub.notify(ids);
  store.hooks.noteGone = (id) => collab.closeNote(id);
  store.hooks.accessRevoked = (userId) => collab.recheckAccess(userId);
  const indexer = new Indexer(store, collab, config.notesDir, log);

  // First run.
  const setup: { code: string | null } = { code: null };
  const userCount = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  if (userCount === 0) {
    const name = config.adminUser.trim().toLowerCase();
    if (name && config.adminPassword) {
      if (!USERNAME_RE.test(name)) throw new Error('DOGEAR_ADMIN_USER must be 2–32 lowercase letters, numbers, - or _');
      const problem = passwordProblem(config.adminPassword, name);
      if (problem) throw new Error(`DOGEAR_ADMIN_PASSWORD: ${problem}`);
      const now = Date.now();
      db.prepare(
        `INSERT INTO users (username, display_name, role, password_hash, color, created_ms, updated_ms, password_changed_ms)
         VALUES (?, ?, 'admin', ?, ?, ?, ?, ?)`,
      ).run(name, name, await hashPassword(config.adminPassword), pickColor(db), now, now, now);
      audit(db, 'setup', { username: name, detail: 'from environment' });
      console.log(`dogear: created admin account "${name}" from DOGEAR_ADMIN_USER / DOGEAR_ADMIN_PASSWORD`);
    } else {
      setup.code = setupCode();
      const where = config.baseUrl ? `${config.baseUrl.origin}/` : `http://<server>:${config.port}/`;
      const lines = ['DogEar needs its first account.', `Open ${where}`, `and enter this setup code:  ${setup.code}`];
      const width = Math.max(...lines.map((l) => l.length)) + 4;
      console.log('');
      console.log(`  ┌${'─'.repeat(width)}┐`);
      for (const l of lines) console.log(`  │  ${l.padEnd(width - 2)}│`);
      console.log(`  └${'─'.repeat(width)}┘`);
      console.log('');
    }
  }

  const started = Date.now();
  for (const u of store.users()) await store.ensureSpace(u.id);
  await indexer.scanAll();
  const notes = (db.prepare('SELECT COUNT(*) AS n FROM notes WHERE deleted = 0').get() as { n: number }).n;
  console.log(`dogear: indexed ${notes} notes in ${Date.now() - started} ms`);
  const readOnly = await indexer.unwritableFolders();
  if (readOnly.length) {
    const who = typeof process.getuid === 'function' ? `${process.getuid()}:${process.getgid?.()}` : 'DogEar';
    console.warn(
      `dogear: can't write to ${readOnly.length} folder${readOnly.length === 1 ? '' : 's'} in the notes folder, such as "${readOnly.slice(0, 3).join('", "')}". ` +
        `Notes there can't be edited, added or moved. Give them to ${who} (on Unraid: chown -R nobody:users on your notes share).`,
    );
  }
  if (!config.noWatch) indexer.start({ polling: config.watchPolling, rescanMinutes: config.rescanMinutes });

  const deps: AppDeps = { config, db, store, collab, indexer, hub, setup, live: { closeSession: () => {}, closeUser: () => {} } };
  const app = await buildApp(deps);
  const sockets = attachCollab(app, deps);
  await app.listen({ port: config.port, host: config.host });
  console.log(`dogear ${config.version}: listening on port ${config.port}`);
  if (!config.baseUrl) console.log('dogear: tip: set DOGEAR_BASE_URL to the address you use through your reverse proxy');

  // Housekeeping.
  const hourly = setInterval(() => {
    try {
      pruneSessions(db);
      pruneThrottle(db);
    } catch (err) {
      console.warn('dogear: housekeeping failed', err);
    }
  }, 60 * 60_000);
  const daily = async () => {
    try {
      const purged = await store.purgeExpiredTrash(config.trashDays * 86_400_000);
      if (purged) console.log(`dogear: emptied ${purged} item(s) older than ${config.trashDays} days from the trash`);
      pruneAudit(db);
      await backupDb(db, path.join(config.configDir, 'backups'));
    } catch (err) {
      console.warn('dogear: daily maintenance failed', err);
    }
  };
  const dailyTimer = setInterval(() => void daily(), 24 * 60 * 60_000);
  setTimeout(() => void daily(), 60_000).unref();
  hourly.unref();
  dailyTimer.unref();

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`dogear: ${signal} received, saving and shutting down`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await indexer.stop();
      await collab.shutdown();
      sockets.close();
      hub.stop();
      await app.close();
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.close();
    } catch (err) {
      console.error('dogear: error while shutting down', err);
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

main().catch((err) => {
  console.error('dogear: failed to start:', err);
  process.exit(1);
});
