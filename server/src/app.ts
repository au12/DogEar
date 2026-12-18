import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastifyMultipart from '@fastify/multipart';
import fastifyCompress from '@fastify/compress';
import proxyaddr from 'proxy-addr';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Config } from './config.js';
import type { DB } from './db.js';
import type { Store, UserRow } from './store.js';
import type { Collab, CollabContext } from './collab.js';
import type { Indexer } from './indexer.js';
import type { Hub } from './events.js';
import { type SessionRow, findSession, touchSession } from './auth.js';
import { HttpError, timingSafeEqualStr } from './util.js';
import { registerAuthRoutes } from './routes-auth.js';
import { registerAdminRoutes } from './routes-admin.js';
import { registerNoteRoutes } from './routes-notes.js';

export interface AppDeps {
  config: Config;
  db: DB;
  store: Store;
  collab: Collab;
  indexer: Indexer;
  hub: Hub;
  /** Code printed to the log that the first visitor needs to create the admin account. */
  setup: { code: string | null };
  /** Filled in once the WebSocket server is attached. */
  live: { closeSession: (sessionId: string) => void; closeUser: (userId: number) => void };
  webDir?: string;
}

export interface Auth {
  user: UserRow;
  session: SessionRow;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: Auth | null;
    cspNonce?: string;
  }
}

const COOKIE = 'dogear_session';
const SECURE_COOKIE = '__Host-dogear_session';

export function isSecure(req: FastifyRequest): boolean {
  return req.protocol === 'https';
}

export function sessionToken(req: FastifyRequest): string | undefined {
  return req.cookies[SECURE_COOKIE] ?? req.cookies[COOKIE];
}

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string, maxAgeMs: number | null): void {
  const secure = isSecure(req);
  reply.setCookie(secure ? SECURE_COOKIE : COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure,
    ...(maxAgeMs ? { maxAge: Math.floor(maxAgeMs / 1000) } : {}),
  });
  // Drop a stale cookie of the other kind (switching between LAN http and proxied https).
  reply.clearCookie(secure ? COOKIE : SECURE_COOKIE, { path: '/', secure: !secure });
}

export function clearSessionCookie(req: FastifyRequest, reply: FastifyReply): void {
  reply.clearCookie(COOKIE, { path: '/' });
  reply.clearCookie(SECURE_COOKIE, { path: '/', secure: true });
}

export function requireUser(req: FastifyRequest): Auth {
  if (!req.auth || req.auth.session.kind !== 'full') throw new HttpError(401, 'Please sign in', 'signed-out');
  return req.auth;
}

export function requireAdmin(req: FastifyRequest): Auth {
  const a = requireUser(req);
  if (a.user.role !== 'admin') throw new HttpError(403, 'Admins only');
  return a;
}

/**
 * A host name or address, maybe with a port, and nothing else. The Host header (or a trusted
 * proxy's X-Forwarded-Host, which a proxy like Nginx Proxy Manager passes on from the client
 * as it is) ends up in links and in the page's Content-Security-Policy, so anything else in it
 * is ignored: a value like `x; script-src *` once added a directive of its own.
 */
const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?)*|\[[0-9a-f:.]{2,45}\])(?::\d{1,5})?$/i;

/** The host this request was made to, or null when the header isn't a plain host. */
export function requestHost(req: FastifyRequest): string | null {
  const h = req.host;
  return typeof h === 'string' && h.length <= 260 && HOST_RE.test(h) ? h : null;
}

function requestProto(req: FastifyRequest): 'http' | 'https' {
  return req.protocol === 'https' ? 'https' : 'http';
}

export function publicOrigin(req: FastifyRequest, config: Config): string {
  return config.baseUrl?.origin ?? `${requestProto(req)}://${requestHost(req) ?? 'localhost'}`;
}

function allowedOrigins(req: FastifyRequest, config: Config): Set<string> {
  const s = new Set<string>();
  const host = requestHost(req);
  if (host) s.add(`${requestProto(req)}://${host}`);
  if (config.baseUrl) s.add(config.baseUrl.origin);
  return s;
}

/**
 * Whether a request is for the API. Decided by the route it matched as well as by its path as
 * sent: the router decodes the path, so `/%61pi/auth/login` reaches /api/auth/login, and it used
 * to skip every check below (rate limit, origin, request header, session).
 */
function isApiRequest(req: FastifyRequest): boolean {
  const route = req.routeOptions?.url;
  return req.url.startsWith('/api/') || (typeof route === 'string' && route.startsWith('/api/'));
}

/** Paths a session that still owes its second step may use. */
const MFA_PATHS = new Set(['/api/auth/state', '/api/auth/mfa', '/api/auth/logout']);
const ENROLL_PATHS = new Set(['/api/auth/state', '/api/auth/logout', '/api/me', '/api/me/totp/begin', '/api/me/totp/enable']);

class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(
    private max: number,
    private windowMs: number,
  ) {
    setInterval(() => {
      const now = Date.now();
      for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
    }, windowMs).unref();
  }
  hit(key: string): boolean {
    const now = Date.now();
    const cur = this.hits.get(key);
    if (!cur || cur.reset < now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      return true;
    }
    cur.n++;
    return cur.n <= this.max;
  }
}

function cspFor(req: FastifyRequest, nonce: string): string {
  const host = requestHost(req);
  const connect = host ? ["'self'", `wss://${host}`, `ws://${host}`] : ["'self'"];
  const parts = [
    "default-src 'self'",
    "script-src 'self'",
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self'",
    `connect-src ${connect.join(' ')}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
  ];
  if (isSecure(req)) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps;
  const app = Fastify({
    logger: {
      // Fastify's own request/lifecycle logs are noise in a container log; problems still show.
      level: config.logLevel === 'debug' || config.logLevel === 'trace' ? config.logLevel : 'warn',
      redact: ['req.headers.cookie', 'req.headers["x-dogear-csrf"]', 'req.headers.authorization'],
    },
    trustProxy: config.trustedProxies.length ? config.trustedProxies : false,
    bodyLimit: 2 * 1024 * 1024,
    logController: new LogController({ disableRequestLogging: true }),
    requestIdHeader: false,
    routerOptions: { ignoreTrailingSlash: true, maxParamLength: 1000 },
  });

  app.decorateRequest('auth', null);
  await app.register(fastifyCookie);
  await app.register(fastifyCompress, { global: true, threshold: 1024, encodings: ['br', 'gzip'] });
  await app.register(fastifyMultipart, { limits: { fileSize: config.maxUploadBytes, files: 1, fields: 5, parts: 6 } });

  const apiLimiter = new RateLimiter(1500, 60_000);

  app.addHook('onRequest', async (req, reply) => {
    const url = req.url;
    if (!isApiRequest(req)) return;
    if (!apiLimiter.hit(req.ip)) {
      reply.code(429).header('Retry-After', '30').send({ error: 'Too many requests. Slow down a little.' });
      return reply;
    }
    const token = sessionToken(req);
    const session = findSession(db, token);
    if (session) {
      const user = deps.store.user(session.user_id);
      if (user && !user.disabled) {
        req.auth = { user, session };
        touchSession(db, session, config.sessionDays * 86_400_000, req.ip);
      }
    }
    const method = req.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      if (method === 'OPTIONS') {
        reply.code(204).send();
        return reply;
      }
    } else {
      // Cross-site request forgery: same-origin only, with headers a form or simple request can't send.
      const origin = req.headers.origin;
      if (origin && !allowedOrigins(req, config).has(origin)) throw new HttpError(403, 'Cross-origin request refused', 'bad-origin');
      const site = req.headers['sec-fetch-site'];
      if (!origin && site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Cross-site request refused', 'bad-origin');
      if (req.headers['x-requested-with'] !== 'dogear') throw new HttpError(403, 'Missing request header', 'bad-request');
      if (req.auth) {
        const sent = String(req.headers['x-dogear-csrf'] ?? '');
        if (!timingSafeEqualStr(sent, req.auth.session.csrf)) throw new HttpError(403, 'Your session changed. Reload the page.', 'bad-csrf');
      }
    }
    const pathOnly = req.routeOptions?.url ?? url.split('?')[0];
    if (req.auth?.session.kind === 'mfa' && !MFA_PATHS.has(pathOnly)) req.auth = null;
    if (req.auth?.session.kind === 'enroll' && !ENROLL_PATHS.has(pathOnly)) {
      throw new HttpError(403, 'Set up two-step sign-in to continue', 'enroll-required');
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    if (!reply.hasHeader('Cross-Origin-Resource-Policy')) reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    reply.header('Origin-Agent-Cluster', '?1');
    if (config.hsts) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (isApiRequest(req)) {
      if (!reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
      if (!reply.hasHeader('Content-Security-Policy')) reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    } else if (!reply.hasHeader('Content-Security-Policy')) {
      reply.header('Content-Security-Policy', cspFor(req, req.cspNonce ?? crypto.randomBytes(16).toString('base64')));
    }
    return payload;
  });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, req, reply) => {
    const status = err instanceof HttpError ? err.statusCode : (err.statusCode ?? 500);
    if (status >= 500) req.log.error({ err, url: req.url }, 'request failed');
    const message = status >= 500 ? 'Something went wrong on the server' : err.code === 'FST_REQ_FILE_TOO_LARGE' ? 'That file is too large' : err.message;
    reply.code(status).send({ error: message, code: err instanceof HttpError ? err.code : undefined });
  });

  app.get('/healthz', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return 'ok';
  });

  await registerAuthRoutes(app, deps);
  await registerAdminRoutes(app, deps);
  await registerNoteRoutes(app, deps);

  // ---------------------------------------------------------------- web client
  const webDir = deps.webDir ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../web/dist');
  const indexFile = path.join(webDir, 'index.html');
  let indexTemplate: string | null = null;
  const loadIndex = () => {
    if (indexTemplate === null || config.version === 'dev') {
      try {
        indexTemplate = fs.readFileSync(indexFile, 'utf8');
      } catch {
        indexTemplate = '<!doctype html><title>DogEar</title><p>The web client has not been built. Run <code>npm run build</code>.</p>';
      }
    }
    return indexTemplate;
  };
  const sendIndex = (req: FastifyRequest, reply: FastifyReply) => {
    const nonce = crypto.randomBytes(16).toString('base64');
    req.cspNonce = nonce;
    reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-cache').send(loadIndex().replaceAll('__CSP_NONCE__', nonce));
  };

  if (fs.existsSync(webDir)) {
    await app.register(fastifyStatic, {
      root: webDir,
      prefix: '/',
      index: false,
      wildcard: true,
      preCompressed: true,
      setHeaders: (reply, file) => {
        const rel = path.relative(webDir, file);
        if (rel.startsWith(`assets${path.sep}`)) reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        else if (rel === 'sw.js') reply.header('Cache-Control', 'no-cache');
        else reply.header('Cache-Control', 'public, max-age=3600');
      },
    });
  }
  app.get('/', (req, reply) => sendIndex(req, reply));
  app.get('/index.html', (req, reply) => sendIndex(req, reply));

  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/') && !/\.[a-z0-9]{1,8}(\?|$)/i.test(req.url)) return sendIndex(req, reply);
    reply.code(404).send({ error: 'Not found' });
  });

  return app;
}

// ---------------------------------------------------------------- WebSocket (live editing)

export function attachCollab(app: FastifyInstance, deps: AppDeps): { close: () => void } {
  const { config, db, collab, store } = deps;
  const trust = proxyaddr.compile(config.trustedProxies.length ? config.trustedProxies : []);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024, perMessageDeflate: false });
  const bySession = new Map<string, Set<WebSocket>>();
  const limiter = new RateLimiter(120, 60_000);

  const reject = (socket: Duplex, code: number, text: string) => {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };

  // Anything thrown from this listener used to stop the whole server: one request with a
  // target like `//[::x` did it (new URL threw). Every upgrade now goes through a try.
  app.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    try {
      upgrade(req, socket, head);
    } catch (err) {
      app.log.warn({ err }, 'refused a malformed WebSocket request');
      try {
        reject(socket, 400, 'Bad Request');
      } catch {
        socket.destroy();
      }
    }
  });

  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const target = req.url ?? '/';
    if (target.split('?')[0] !== '/api/collab') return reject(socket, 404, 'Not Found');
    const ip = proxyaddr(req, trust);
    if (!limiter.hit(ip)) return reject(socket, 429, 'Too Many Requests');
    // Same-origin only (cross-site WebSocket hijacking).
    const viaProxy = trust(req.socket.remoteAddress ?? '', 0);
    const fwdProto = viaProxy && req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0].trim().toLowerCase() : '';
    const proto = fwdProto === 'https' || (!fwdProto && (req.socket as { encrypted?: boolean }).encrypted) ? 'https' : 'http';
    const host = String((viaProxy && req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']).split(',')[0].trim() : req.headers.host) ?? '');
    const allowed = new Set<string>();
    if (host.length <= 260 && HOST_RE.test(host)) allowed.add(`${proto}://${host}`);
    if (config.baseUrl) allowed.add(config.baseUrl.origin);
    const origin = req.headers.origin;
    if (!origin || !allowed.has(origin)) return reject(socket, 403, 'Forbidden');
    const cookies = app.parseCookie(req.headers.cookie ?? '');
    const session = findSession(db, cookies[SECURE_COOKIE] ?? cookies[COOKIE]);
    if (!session || session.kind !== 'full') return reject(socket, 401, 'Unauthorized');
    const user = store.user(session.user_id);
    if (!user || user.disabled) return reject(socket, 401, 'Unauthorized');

    wss.handleUpgrade(req, socket, head, (ws) => {
      try {
        accept(ws, req, user, session);
      } catch (err) {
        app.log.warn({ err }, 'dropped a live-editing connection that failed to start');
        ws.terminate();
      }
    });
  };

  const accept = (ws: WebSocket, req: IncomingMessage, user: UserRow, session: SessionRow) => {
    const headers = new Headers();
    for (const h of ['user-agent', 'origin']) {
      const v = req.headers[h];
      if (typeof v === 'string') {
        try {
          headers.set(h, v);
        } catch {
          /* not a valid header value: leave it out */
        }
      }
    }
    let request: Request;
    try {
      request = new Request(`http://localhost${req.url ?? '/'}`, { headers });
    } catch {
      request = new Request('http://localhost/api/collab', { headers });
    }
    const context: CollabContext = { userId: user.id, sessionId: session.id, csrf: session.csrf, name: user.display_name, color: user.color };
    const conn = collab.hocuspocus.handleConnection(ws as unknown as globalThis.WebSocket, request, context);
    const set = bySession.get(session.id) ?? new Set<WebSocket>();
    set.add(ws);
    bySession.set(session.id, set);
    let alive = true;
    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      if (!isBinary) return;
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      conn.handleMessage(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    });
    ws.on('pong', () => {
      alive = true;
      conn.touch();
    });
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 20_000);
    ws.on('close', (code: number, reason: Buffer) => {
      clearInterval(ping);
      set.delete(ws);
      if (!set.size) bySession.delete(session.id);
      conn.handleClose({ code, reason: reason.toString() });
    });
    ws.on('error', () => ws.terminate());
  };

  // Sessions can be revoked or expire while a socket is open.
  const sweep = setInterval(() => {
    for (const [sid, set] of bySession) {
      const row = db.prepare('SELECT s.expires_ms, u.disabled FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?').get(sid) as
        { expires_ms: number; disabled: number } | undefined;
      if (!row || row.expires_ms < Date.now() || row.disabled) for (const ws of set) ws.close(4401, 'signed-out');
    }
  }, 60_000);
  sweep.unref();

  deps.live.closeSession = (id: string) => {
    for (const ws of bySession.get(id) ?? []) ws.close(4401, 'signed-out');
    deps.hub.closeSession(id);
  };
  deps.live.closeUser = (userId: number) => {
    for (const [sid, set] of bySession) {
      const row = db.prepare('SELECT user_id FROM sessions WHERE id = ?').get(sid) as { user_id: number } | undefined;
      if (!row || row.user_id === userId) for (const ws of set) ws.close(4401, 'signed-out');
    }
    deps.hub.closeUser(userId);
  };

  return {
    close: () => {
      clearInterval(sweep);
      for (const set of bySession.values()) for (const ws of set) ws.close(1001, 'server-restart');
      wss.close();
    },
  };
}
