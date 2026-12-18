import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppDeps } from './app.js';
import { clearSessionCookie, publicOrigin, requireUser, setSessionCookie, sessionToken } from './app.js';
import {
  MFA_MAX_ATTEMPTS,
  MFA_TTL_MS,
  USERNAME_RE,
  audit,
  checkUserTotp,
  consumeOneTimeToken,
  createSession,
  decrypt,
  encrypt,
  findSession,
  hashPassword,
  loginRules,
  newRecoveryCodes,
  newTotpSecret,
  passwordProblem,
  peekOneTimeToken,
  pickColor,
  recoveryCodesLeft,
  securityLog,
  mfaRule,
  throttleClear,
  throttleFail,
  throttleWait,
  totpSetupInfo,
  totpStep,
  useRecoveryCode,
  verifyPassword,
} from './auth.js';
import { getSetting } from './db.js';
import type { UserRow } from './store.js';
import { HttpError, clampStr, timingSafeEqualStr } from './util.js';

const ENROLL_TTL_MS = 30 * 60_000;

export function userDTO(deps: AppDeps, u: UserRow) {
  let prefs: Record<string, unknown> = {};
  try {
    prefs = JSON.parse(u.prefs);
  } catch {
    /* ignore */
  }
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    role: u.role,
    color: u.color,
    totpEnabled: !!u.totp_enabled,
    recoveryCodesLeft: u.totp_enabled ? recoveryCodesLeft(deps.db, u.id) : 0,
    prefs,
  };
}

function meta(req: FastifyRequest) {
  return { ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') };
}

function body<T = Record<string, unknown>>(req: FastifyRequest): T {
  return (req.body && typeof req.body === 'object' ? req.body : {}) as T;
}

export async function registerAuthRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, store, config } = deps;
  const sessionTtl = () => config.sessionDays * 86_400_000;

  /** Ends the step-up session and starts the real one (or the 2FA enrollment one). */
  function startSession(req: FastifyRequest, reply: FastifyReply, user: UserRow, how: string) {
    const old = findSession(db, sessionToken(req));
    if (old) db.prepare('DELETE FROM sessions WHERE id = ?').run(old.id);
    const require2fa = getSetting(db, 'require2fa', false);
    if (require2fa && !user.totp_enabled) {
      const { token, row } = createSession(db, user.id, 'enroll', ENROLL_TTL_MS, meta(req));
      setSessionCookie(req, reply, token, null);
      return { next: 'enroll' as const, csrf: row.csrf };
    }
    const { token, row } = createSession(db, user.id, 'full', sessionTtl(), meta(req));
    setSessionCookie(req, reply, token, sessionTtl());
    audit(db, 'login', { userId: user.id, username: user.username, ip: req.ip, detail: how });
    return { next: 'done' as const, csrf: row.csrf };
  }

  app.get('/api/auth/state', async (req) => {
    const needsSetup = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n === 0;
    const a = req.auth;
    return {
      needsSetup,
      session: a?.session.kind ?? null,
      csrf: a?.session.csrf ?? null,
      user: a && a.session.kind !== 'mfa' ? userDTO(deps, a.user) : null,
      require2fa: getSetting(db, 'require2fa', false),
      version: config.version,
      trashDays: config.trashDays,
    };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const b = body<{ username?: string; password?: string }>(req);
    const username = clampStr(b.username, 64).trim().toLowerCase();
    const password = clampStr(b.password, 300);
    const rules = loginRules(req.ip, username);
    const wait = throttleWait(db, rules);
    if (wait > 0) {
      securityLog(`login blocked (too many attempts) for "${username}" from ${req.ip}`);
      reply.header('Retry-After', String(Math.ceil(wait / 1000)));
      throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(wait / 60_000)} minute${wait > 60_000 ? 's' : ''}.`);
    }
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
    const ok = await verifyPassword(user?.password_hash, password);
    if (!ok || !user || user.disabled) {
      throttleFail(db, rules);
      audit(db, 'login.failed', { userId: user?.id ?? null, username, ip: req.ip, detail: user?.disabled ? 'disabled' : 'password' });
      securityLog(`authentication failure for "${username}" from ${req.ip}`);
      throw new HttpError(401, 'Wrong username or password');
    }
    throttleClear(db, rules);
    if (user.totp_enabled) {
      const old = findSession(db, sessionToken(req));
      if (old) db.prepare('DELETE FROM sessions WHERE id = ?').run(old.id);
      const { token, row } = createSession(db, user.id, 'mfa', MFA_TTL_MS, meta(req));
      setSessionCookie(req, reply, token, null);
      return { next: 'mfa', csrf: row.csrf };
    }
    return startSession(req, reply, user, 'password');
  });

  app.post('/api/auth/mfa', async (req, reply) => {
    const a = req.auth;
    if (!a || a.session.kind !== 'mfa') throw new HttpError(401, 'Your sign-in expired. Start again.', 'signed-out');
    const b = body<{ code?: string; recovery?: boolean }>(req);
    const code = clampStr(b.code, 40);
    const rules = [...loginRules(req.ip, a.user.username), mfaRule(a.user.id)];
    if (throttleWait(db, rules) > 0) {
      securityLog(`second step blocked (too many attempts) for "${a.user.username}" from ${req.ip}`);
      throw new HttpError(429, 'Too many attempts. Try again later.');
    }
    const fresh = store.user(a.user.id)!;
    const ok = b.recovery ? useRecoveryCode(db, fresh.id, code) : checkUserTotp(db, fresh, code);
    if (!ok) {
      throttleFail(db, rules);
      const attempts = a.session.attempts + 1;
      audit(db, 'login.failed', { userId: fresh.id, username: fresh.username, ip: req.ip, detail: b.recovery ? 'recovery-code' : 'totp' });
      securityLog(`authentication failure for "${fresh.username}" from ${req.ip} (second step)`);
      if (attempts >= MFA_MAX_ATTEMPTS) {
        db.prepare('DELETE FROM sessions WHERE id = ?').run(a.session.id);
        clearSessionCookie(req, reply);
        throw new HttpError(401, 'Too many wrong codes. Sign in again.', 'signed-out');
      }
      db.prepare('UPDATE sessions SET attempts = ? WHERE id = ?').run(attempts, a.session.id);
      throw new HttpError(401, b.recovery ? "That recovery code didn't work" : "That code didn't work. Codes change every 30 seconds.");
    }
    throttleClear(db, [mfaRule(fresh.id)]);
    const result = startSession(req, reply, fresh, b.recovery ? 'recovery-code' : 'totp');
    return { ...result, recoveryCodesLeft: b.recovery ? recoveryCodesLeft(db, fresh.id) : undefined };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const s = findSession(db, sessionToken(req));
    if (s) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id);
      deps.live.closeSession(s.id);
    }
    clearSessionCookie(req, reply);
    return { ok: true };
  });

  // ---------------------------------------------------------------- first run

  app.post('/api/setup', async (req, reply) => {
    const count = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    if (count > 0 || !deps.setup.code) throw new HttpError(409, 'DogEar is already set up');
    const b = body<{ code?: string; username?: string; displayName?: string; password?: string }>(req);
    const rules = loginRules(req.ip, 'setup');
    if (throttleWait(db, rules) > 0) throw new HttpError(429, 'Too many attempts. Try again later.');
    const given = clampStr(b.code, 40).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!timingSafeEqualStr(given, deps.setup.code.replace(/[^A-Z0-9]/g, ''))) {
      throttleFail(db, rules);
      securityLog(`setup code rejected from ${req.ip}`);
      throw new HttpError(403, "That setup code doesn't match the one in the container log");
    }
    const username = clampStr(b.username, 32).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) throw new HttpError(400, 'Usernames are 2–32 lowercase letters, numbers, - or _');
    const problem = passwordProblem(b.password, username);
    if (problem) throw new HttpError(400, problem);
    const displayName = clampStr(b.displayName, 60).trim() || username;
    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO users (username, display_name, role, password_hash, color, created_ms, updated_ms, password_changed_ms)
         VALUES (?, ?, 'admin', ?, ?, ?, ?, ?)`,
      )
      .run(username, displayName, await hashPassword(b.password as string), pickColor(db), now, now, now);
    deps.setup.code = null;
    const user = store.user(Number(info.lastInsertRowid))!;
    await store.ensureSpace(user.id);
    await deps.indexer.scanSpace(user.id);
    audit(db, 'setup', { userId: user.id, username, ip: req.ip });
    return startSession(req, reply, user, 'setup');
  });

  // ---------------------------------------------------------------- invites and password resets

  app.get<{ Params: { token: string } }>('/api/invite/:token', async (req) => {
    const t = peekOneTimeToken(db, req.params.token);
    const user = t ? store.user(t.user_id) : undefined;
    if (!t || !user || user.disabled) throw new HttpError(404, 'This link has expired or was already used');
    return { kind: t.kind, username: user.username, displayName: user.display_name };
  });

  app.post('/api/invite', async (req, reply) => {
    const b = body<{ token?: string; password?: string; displayName?: string }>(req);
    const token = clampStr(b.token, 100);
    const rules = loginRules(req.ip, 'invite');
    if (throttleWait(db, rules) > 0) throw new HttpError(429, 'Too many attempts. Try again later.');
    const t = peekOneTimeToken(db, token);
    const user = t ? store.user(t.user_id) : undefined;
    if (!t || !user || user.disabled) {
      throttleFail(db, rules);
      throw new HttpError(404, 'This link has expired or was already used');
    }
    const problem = passwordProblem(b.password, user.username);
    if (problem) throw new HttpError(400, problem);
    if (!consumeOneTimeToken(db, token)) throw new HttpError(404, 'This link has expired or was already used');
    const displayName = clampStr(b.displayName, 60).trim();
    db.prepare('UPDATE users SET password_hash = ?, password_changed_ms = ?, updated_ms = ?, display_name = COALESCE(NULLIF(?, \'\'), display_name) WHERE id = ?').run(
      await hashPassword(b.password as string),
      Date.now(),
      Date.now(),
      displayName,
      user.id,
    );
    // A reset signs out everywhere else.
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    deps.live.closeUser(user.id);
    audit(db, t.kind === 'invite' ? 'invite.accepted' : 'password.reset', { userId: user.id, username: user.username, ip: req.ip });
    await store.ensureSpace(user.id);
    const fresh = store.user(user.id)!;
    if (fresh.totp_enabled) {
      // Resetting a password never skips the second step.
      const { token: s, row } = createSession(db, fresh.id, 'mfa', MFA_TTL_MS, meta(req));
      setSessionCookie(req, reply, s, null);
      return { next: 'mfa', csrf: row.csrf };
    }
    return startSession(req, reply, fresh, t.kind);
  });

  // ---------------------------------------------------------------- your account

  app.get('/api/me', async (req) => {
    const a = req.auth;
    if (!a || a.session.kind === 'mfa') throw new HttpError(401, 'Please sign in', 'signed-out');
    return userDTO(deps, a.user);
  });

  app.patch('/api/me', async (req) => {
    const { user } = requireUser(req);
    const b = body<{ displayName?: string; color?: string; prefs?: Record<string, unknown> }>(req);
    if (b.displayName !== undefined) {
      const name = clampStr(b.displayName, 60).trim();
      if (!name) throw new HttpError(400, 'Enter a name');
      db.prepare('UPDATE users SET display_name = ?, updated_ms = ? WHERE id = ?').run(name, Date.now(), user.id);
    }
    if (b.color !== undefined) {
      if (typeof b.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(b.color)) throw new HttpError(400, 'Pick a colour');
      db.prepare('UPDATE users SET color = ?, updated_ms = ? WHERE id = ?').run(b.color, Date.now(), user.id);
    }
    if (b.prefs !== undefined) {
      const json = JSON.stringify(b.prefs ?? {});
      if (json.length > 8000 || typeof b.prefs !== 'object' || Array.isArray(b.prefs)) throw new HttpError(400, 'Preferences are too large');
      db.prepare('UPDATE users SET prefs = ?, updated_ms = ? WHERE id = ?').run(json, Date.now(), user.id);
    }
    return userDTO(deps, store.user(user.id)!);
  });

  app.post('/api/me/password', async (req) => {
    const { user, session } = requireUser(req);
    const b = body<{ current?: string; next?: string }>(req);
    const rules = loginRules(req.ip, user.username);
    if (throttleWait(db, rules) > 0) throw new HttpError(429, 'Too many attempts. Try again later.');
    if (!(await verifyPassword(user.password_hash, clampStr(b.current, 300)))) {
      throttleFail(db, rules);
      securityLog(`authentication failure for "${user.username}" from ${req.ip} (password change)`);
      throw new HttpError(400, 'Your current password is wrong');
    }
    const problem = passwordProblem(b.next, user.username);
    if (problem) throw new HttpError(400, problem);
    db.prepare('UPDATE users SET password_hash = ?, password_changed_ms = ?, updated_ms = ? WHERE id = ?').run(
      await hashPassword(b.next as string),
      Date.now(),
      Date.now(),
      user.id,
    );
    const others = db.prepare('SELECT id FROM sessions WHERE user_id = ? AND id != ?').all(user.id, session.id) as Array<{ id: string }>;
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(user.id, session.id);
    for (const o of others) deps.live.closeSession(o.id);
    audit(db, 'password.changed', { userId: user.id, username: user.username, ip: req.ip });
    return { ok: true, signedOutOthers: others.length };
  });

  app.post('/api/me/totp/begin', async (req) => {
    const a = req.auth;
    if (!a || (a.session.kind !== 'full' && a.session.kind !== 'enroll')) throw new HttpError(401, 'Please sign in', 'signed-out');
    if (a.user.totp_enabled) throw new HttpError(400, 'Two-step sign-in is already on');
    const secret = newTotpSecret();
    db.prepare('UPDATE users SET totp_secret = ?, updated_ms = ? WHERE id = ?').run(encrypt(secret), Date.now(), a.user.id);
    const label = config.baseUrl ? `${a.user.username}@${config.baseUrl.host}` : a.user.username;
    const { uri, qrSvg } = await totpSetupInfo(secret, label);
    return { secret, uri, qrSvg };
  });

  app.post('/api/me/totp/enable', async (req, reply) => {
    const a = req.auth;
    if (!a || (a.session.kind !== 'full' && a.session.kind !== 'enroll')) throw new HttpError(401, 'Please sign in', 'signed-out');
    const user = store.user(a.user.id)!;
    if (user.totp_enabled) throw new HttpError(400, 'Two-step sign-in is already on');
    if (!user.totp_secret) throw new HttpError(400, 'Start setup again');
    const step = totpStep(decrypt(user.totp_secret), clampStr(body<{ code?: string }>(req).code, 20));
    if (step === null) throw new HttpError(400, "That code didn't match. Check the time on your phone and try the next code.");
    db.prepare('UPDATE users SET totp_enabled = 1, totp_last_step = ?, updated_ms = ? WHERE id = ?').run(step, Date.now(), user.id);
    const codes = newRecoveryCodes(db, user.id);
    audit(db, '2fa.enabled', { userId: user.id, username: user.username, ip: req.ip });
    let next: string | undefined;
    let csrf: string | undefined;
    if (a.session.kind === 'enroll') {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(a.session.id);
      const { token, row } = createSession(db, user.id, 'full', sessionTtl(), meta(req));
      setSessionCookie(req, reply, token, sessionTtl());
      audit(db, 'login', { userId: user.id, username: user.username, ip: req.ip, detail: 'enrolled' });
      next = 'done';
      csrf = row.csrf;
    }
    return { recoveryCodes: codes, next, csrf };
  });

  app.post('/api/me/totp/disable', async (req) => {
    const { user } = requireUser(req);
    if (getSetting(db, 'require2fa', false)) throw new HttpError(400, 'Your admin requires two-step sign-in for everyone');
    const b = body<{ password?: string; code?: string }>(req);
    const rules = loginRules(req.ip, user.username);
    if (throttleWait(db, rules) > 0) throw new HttpError(429, 'Too many attempts. Try again later.');
    const fresh = store.user(user.id)!;
    const pwOk = await verifyPassword(fresh.password_hash, clampStr(b.password, 300));
    const code = clampStr(b.code, 40);
    const codeOk = pwOk && (checkUserTotp(db, fresh, code) || useRecoveryCode(db, fresh.id, code));
    if (!codeOk) {
      throttleFail(db, rules);
      throw new HttpError(400, 'Password or code is wrong');
    }
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = 0, updated_ms = ? WHERE id = ?').run(Date.now(), user.id);
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(user.id);
    audit(db, '2fa.disabled', { userId: user.id, username: user.username, ip: req.ip });
    return { ok: true };
  });

  app.post('/api/me/recovery-codes', async (req) => {
    const { user } = requireUser(req);
    if (!user.totp_enabled) throw new HttpError(400, 'Turn on two-step sign-in first');
    const rules = loginRules(req.ip, user.username);
    if (throttleWait(db, rules) > 0) throw new HttpError(429, 'Too many attempts. Try again later.');
    if (!(await verifyPassword(user.password_hash, clampStr(body<{ password?: string }>(req).password, 300)))) {
      throttleFail(db, rules);
      throw new HttpError(400, 'Your password is wrong');
    }
    audit(db, '2fa.recovery-codes', { userId: user.id, username: user.username, ip: req.ip });
    return { recoveryCodes: newRecoveryCodes(db, user.id) };
  });

  app.get('/api/me/sessions', async (req) => {
    const { user, session } = requireUser(req);
    const rows = db
      .prepare("SELECT id, created_ms, last_seen_ms, ip, user_agent FROM sessions WHERE user_id = ? AND kind = 'full' ORDER BY last_seen_ms DESC")
      .all(user.id) as Array<{ id: string; created_ms: number; last_seen_ms: number; ip: string | null; user_agent: string | null }>;
    return rows.map((r) => ({
      id: r.id,
      current: r.id === session.id,
      createdMs: r.created_ms,
      lastSeenMs: r.last_seen_ms,
      ip: r.ip,
      userAgent: r.user_agent,
    }));
  });

  app.delete<{ Params: { id: string } }>('/api/me/sessions/:id', async (req) => {
    const { user } = requireUser(req);
    const r = db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(req.params.id, user.id);
    if (r.changes) deps.live.closeSession(req.params.id);
    return { ok: true };
  });

  app.post('/api/me/sessions/revoke-others', async (req) => {
    const { user, session } = requireUser(req);
    const others = db.prepare('SELECT id FROM sessions WHERE user_id = ? AND id != ?').all(user.id, session.id) as Array<{ id: string }>;
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(user.id, session.id);
    for (const o of others) deps.live.closeSession(o.id);
    audit(db, 'sessions.revoked', { userId: user.id, username: user.username, ip: req.ip, detail: String(others.length) });
    return { ok: true, count: others.length };
  });

  app.get('/api/people', async (req) => {
    requireUser(req);
    return db.prepare('SELECT id, username, display_name AS displayName, color FROM users WHERE disabled = 0 ORDER BY display_name').all();
  });

  void publicOrigin;
}
