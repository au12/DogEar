import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';
import type { DB } from './db.js';
import type { UserRow } from './store.js';
import { randomToken, sha256, timingSafeEqualStr } from './util.js';

// ---------------------------------------------------------------- secret key (encrypts TOTP secrets at rest)

let key: Buffer | null = null;

export function loadSecretKey(configDir: string): void {
  const file = path.join(configDir, 'secret.key');
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    const buf = Buffer.from(raw, 'base64');
    if (buf.length !== 32) throw new Error('bad key length');
    key = buf;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    key = crypto.randomBytes(32);
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(file, `${key.toString('base64')}\n`, { mode: 0o600 });
  }
}

function getKey(): Buffer {
  if (!key) throw new Error('secret key not loaded');
  return key;
}

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}

export function decrypt(blob: string): string {
  if (!blob.startsWith('v1.')) throw new Error('unknown format');
  const buf = Buffer.from(blob.slice(3), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', getKey(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}

// ---------------------------------------------------------------- passwords

const ARGON = { algorithm: 2 /* Argon2id */, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
let dummyHash: Promise<string> | null = null;

export function hashPassword(pw: string): Promise<string> {
  return argonHash(pw, ARGON);
}

/** Verifies a password; with no hash, burns the same time so unknown users can't be told apart. */
export async function verifyPassword(hash: string | null | undefined, pw: string): Promise<boolean> {
  if (!hash) {
    dummyHash ??= argonHash(randomToken(16), ARGON);
    await argonVerify(await dummyHash, pw).catch(() => false);
    return false;
  }
  try {
    return await argonVerify(hash, pw);
  } catch {
    return false;
  }
}

const COMMON = new Set([
  'password',
  'password1',
  'password123',
  '1234567890',
  '12345678910',
  'qwertyuiop',
  'iloveyou12',
  'letmein123',
  'welcome123',
  'changeme123',
  'administrator',
]);

export function passwordProblem(pw: unknown, username?: string): string | null {
  if (typeof pw !== 'string') return 'Enter a password';
  if (pw.length < 10) return 'Use at least 10 characters';
  if (pw.length > 256) return 'That password is too long';
  if (COMMON.has(pw.toLowerCase())) return 'That password is too common';
  if (username && pw.toLowerCase().includes(username.toLowerCase()) && pw.length < username.length + 6)
    return "Don't build the password around your username";
  if (/^(.)\1+$/.test(pw)) return 'That password is too easy to guess';
  return null;
}

// ---------------------------------------------------------------- TOTP

export function newTotpSecret(): string {
  return new Secret({ size: 20 }).base32;
}

function totpFor(secretB32: string, label: string): TOTP {
  return new TOTP({ issuer: 'DogEar', label, secret: Secret.fromBase32(secretB32), algorithm: 'SHA1', digits: 6, period: 30 });
}

export async function totpSetupInfo(secretB32: string, label: string): Promise<{ uri: string; qrSvg: string }> {
  const uri = totpFor(secretB32, label).toString();
  const qrSvg = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  return { uri, qrSvg };
}

/** Returns the time step a code belongs to, or null. Codes from the step before or after are accepted. */
export function totpStep(secretB32: string, code: string, now = Date.now()): number | null {
  const token = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(token)) return null;
  const delta = totpFor(secretB32, 'x').validate({ token, timestamp: now, window: 1 });
  if (delta === null) return null;
  return Math.floor(now / 1000 / 30) + delta;
}

/** Verifies a user's TOTP code once: a code that already worked is refused (no replays). */
export function checkUserTotp(db: DB, user: UserRow, code: string): boolean {
  if (!user.totp_enabled || !user.totp_secret) return false;
  let secret: string;
  try {
    secret = decrypt(user.totp_secret);
  } catch {
    return false;
  }
  const step = totpStep(secret, code);
  if (step === null || step <= user.totp_last_step) return false;
  db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, user.id);
  return true;
}

// ---------------------------------------------------------------- recovery codes

function formatRecovery(raw: string): string {
  return `${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
}

function normalizeRecovery(code: string): string {
  return String(code ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function newRecoveryCodes(db: DB, userId: number): string[] {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const codes: string[] = [];
  for (let i = 0; i < 10; i++) {
    let raw = '';
    for (const b of crypto.randomBytes(10)) raw += alphabet[b % alphabet.length];
    codes.push(formatRecovery(raw));
  }
  db.transaction(() => {
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
    const ins = db.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)');
    for (const c of codes) ins.run(userId, sha256(`dogear-recovery:${normalizeRecovery(c)}`));
  })();
  return codes;
}

export function useRecoveryCode(db: DB, userId: number, code: string): boolean {
  const h = sha256(`dogear-recovery:${normalizeRecovery(code)}`);
  const rows = db.prepare('SELECT id, code_hash FROM recovery_codes WHERE user_id = ? AND used_ms IS NULL').all(userId) as Array<{
    id: number;
    code_hash: string;
  }>;
  let hit: number | null = null;
  for (const r of rows) if (timingSafeEqualStr(r.code_hash, h)) hit = r.id;
  if (hit === null) return false;
  db.prepare('UPDATE recovery_codes SET used_ms = ? WHERE id = ?').run(Date.now(), hit);
  return true;
}

export function recoveryCodesLeft(db: DB, userId: number): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_ms IS NULL').get(userId) as { n: number }).n;
}

// ---------------------------------------------------------------- throttling

interface ThrottleRule {
  key: string;
  max: number;
  windowMs: number;
  lockMs: number;
}

export function loginRules(ip: string, username: string): ThrottleRule[] {
  const u = username.toLowerCase().slice(0, 64);
  return [
    { key: `ui:${u}:${ip}`, max: 5, windowMs: 15 * 60_000, lockMs: 15 * 60_000 },
    { key: `ip:${ip}`, max: 25, windowMs: 15 * 60_000, lockMs: 60 * 60_000 },
    { key: `u:${u}`, max: 50, windowMs: 60 * 60_000, lockMs: 15 * 60_000 },
  ];
}

/**
 * Second-step codes, counted per account and cleared only by a right code. The password step's
 * counters are cleared by a right password, so someone who has the password could otherwise
 * sign in again and again for fresh guesses from as many addresses as they like.
 */
export function mfaRule(userId: number): ThrottleRule {
  return { key: `mfa:${userId}`, max: 10, windowMs: 30 * 60_000, lockMs: 15 * 60_000 };
}

/** Milliseconds until any of the rules unlocks, or 0 if none is locked. */
export function throttleWait(db: DB, rules: ThrottleRule[]): number {
  const now = Date.now();
  let wait = 0;
  for (const r of rules) {
    const row = db.prepare('SELECT locked_until_ms FROM throttle WHERE key = ?').get(r.key) as { locked_until_ms: number } | undefined;
    if (row && row.locked_until_ms > now) wait = Math.max(wait, row.locked_until_ms - now);
  }
  return wait;
}

export function throttleFail(db: DB, rules: ThrottleRule[]): void {
  const now = Date.now();
  for (const r of rules) {
    const row = db.prepare('SELECT * FROM throttle WHERE key = ?').get(r.key) as
      | { failures: number; window_start_ms: number; locked_until_ms: number; lock_count: number }
      | undefined;
    if (!row || now - row.window_start_ms > r.windowMs) {
      db.prepare(
        `INSERT INTO throttle (key, failures, window_start_ms, locked_until_ms, lock_count) VALUES (?, 1, ?, 0, ?)
         ON CONFLICT(key) DO UPDATE SET failures = 1, window_start_ms = excluded.window_start_ms`,
      ).run(r.key, now, row?.lock_count ?? 0);
      continue;
    }
    const failures = row.failures + 1;
    if (failures >= r.max) {
      // Each lock in a row doubles, up to a day.
      const lock = Math.min(r.lockMs * 2 ** Math.min(row.lock_count, 6), 24 * 60 * 60_000);
      db.prepare('UPDATE throttle SET failures = 0, window_start_ms = ?, locked_until_ms = ?, lock_count = lock_count + 1 WHERE key = ?').run(
        now,
        now + lock,
        r.key,
      );
    } else db.prepare('UPDATE throttle SET failures = ? WHERE key = ?').run(failures, r.key);
  }
}

export function throttleClear(db: DB, rules: ThrottleRule[]): void {
  // A successful sign-in clears the per-account counters, not the per-address one.
  for (const r of rules) if (!r.key.startsWith('ip:')) db.prepare('DELETE FROM throttle WHERE key = ?').run(r.key);
}

export function pruneThrottle(db: DB): void {
  db.prepare('DELETE FROM throttle WHERE locked_until_ms < ? AND window_start_ms < ?').run(Date.now(), Date.now() - 24 * 60 * 60_000);
}

// ---------------------------------------------------------------- sessions

export type SessionKind = 'full' | 'mfa' | 'enroll';

export interface SessionRow {
  id: string;
  user_id: number;
  kind: SessionKind;
  csrf: string;
  created_ms: number;
  last_seen_ms: number;
  expires_ms: number;
  ip: string | null;
  user_agent: string | null;
  attempts: number;
}

export const MFA_TTL_MS = 5 * 60_000;
export const MFA_MAX_ATTEMPTS = 5;

export function createSession(
  db: DB,
  userId: number,
  kind: SessionKind,
  ttlMs: number,
  meta: { ip: string; userAgent: string },
): { token: string; row: SessionRow } {
  const token = randomToken(32);
  const now = Date.now();
  const row: SessionRow = {
    id: sha256(token),
    user_id: userId,
    kind,
    csrf: randomToken(24),
    created_ms: now,
    last_seen_ms: now,
    expires_ms: now + ttlMs,
    ip: meta.ip,
    user_agent: meta.userAgent.slice(0, 300),
    attempts: 0,
  };
  db.prepare(
    `INSERT INTO sessions (id, user_id, kind, csrf, created_ms, last_seen_ms, expires_ms, ip, user_agent, attempts)
     VALUES (@id, @user_id, @kind, @csrf, @created_ms, @last_seen_ms, @expires_ms, @ip, @user_agent, 0)`,
  ).run(row);
  return { token, row };
}

export function findSession(db: DB, token: string | undefined): SessionRow | null {
  if (!token || token.length < 20 || token.length > 100) return null;
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sha256(token)) as SessionRow | undefined;
  if (!row) return null;
  if (row.expires_ms < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    return null;
  }
  return row;
}

/** Sliding expiry for full sessions, written at most once a minute. */
export function touchSession(db: DB, s: SessionRow, ttlMs: number, ip: string): void {
  const now = Date.now();
  if (now - s.last_seen_ms < 60_000) return;
  const expires = s.kind === 'full' ? now + ttlMs : s.expires_ms;
  db.prepare('UPDATE sessions SET last_seen_ms = ?, expires_ms = ?, ip = ? WHERE id = ?').run(now, expires, ip, s.id);
}

export function pruneSessions(db: DB): void {
  db.prepare('DELETE FROM sessions WHERE expires_ms < ?').run(Date.now());
  db.prepare('DELETE FROM tokens WHERE expires_ms < ?').run(Date.now() - 7 * 24 * 60 * 60_000);
}

// ---------------------------------------------------------------- one-time tokens (invites, password resets)

export function createOneTimeToken(db: DB, kind: 'invite' | 'reset', userId: number, ttlMs: number): string {
  const token = randomToken(24);
  db.prepare('DELETE FROM tokens WHERE user_id = ? AND kind IN (\'invite\', \'reset\') AND used_ms IS NULL').run(userId);
  db.prepare('INSERT INTO tokens (hash, kind, user_id, created_ms, expires_ms) VALUES (?, ?, ?, ?, ?)').run(
    sha256(token),
    kind,
    userId,
    Date.now(),
    Date.now() + ttlMs,
  );
  return token;
}

export function peekOneTimeToken(db: DB, token: string): { kind: string; user_id: number } | null {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const row = db.prepare('SELECT kind, user_id, expires_ms, used_ms FROM tokens WHERE hash = ?').get(sha256(token)) as
    | { kind: string; user_id: number; expires_ms: number; used_ms: number | null }
    | undefined;
  if (!row || row.used_ms || row.expires_ms < Date.now()) return null;
  return { kind: row.kind, user_id: row.user_id };
}

export function consumeOneTimeToken(db: DB, token: string): boolean {
  const r = db.prepare('UPDATE tokens SET used_ms = ? WHERE hash = ? AND used_ms IS NULL AND expires_ms > ?').run(Date.now(), sha256(token), Date.now());
  return r.changes === 1;
}

// ---------------------------------------------------------------- audit

export function audit(
  db: DB,
  event: string,
  opts: { userId?: number | null; username?: string | null; ip?: string | null; detail?: string | null } = {},
): void {
  db.prepare('INSERT INTO audit (ts_ms, user_id, username, ip, event, detail) VALUES (?, ?, ?, ?, ?, ?)').run(
    Date.now(),
    opts.userId ?? null,
    opts.username ?? null,
    opts.ip ?? null,
    event,
    opts.detail ?? null,
  );
}

export function pruneAudit(db: DB): void {
  db.prepare('DELETE FROM audit WHERE ts_ms < ?').run(Date.now() - 365 * 24 * 60 * 60_000);
}

/** One line per security event on stdout, in a shape fail2ban and CrowdSec can match. */
export function securityLog(message: string): void {
  process.stdout.write(`${new Date().toISOString()} dogear-security: ${message}\n`);
}

// Thread colours: each person writes in one. All keep white text readable (≥ 4.5:1).
export const USER_COLORS = ['#c2410c', '#6741d9', '#1864ab', '#c2255c', '#0b7285', '#a15c07', '#2b8a3e', '#862e9c'];

export function pickColor(db: DB): string {
  const used = new Set((db.prepare('SELECT color FROM users').all() as Array<{ color: string }>).map((r) => r.color));
  return USER_COLORS.find((c) => !used.has(c)) ?? USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];
}

export const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
