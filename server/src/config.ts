import path from 'node:path';

function env(name: string, fallback = ''): string {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function bool(name: string, fallback: boolean): boolean {
  const v = env(name).toLowerCase();
  if (!v) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v);
}

function int(name: string, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number.parseInt(env(name), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function baseUrl(): URL | null {
  const raw = env('DOGEAR_BASE_URL').replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol');
    return u;
  } catch {
    console.warn(`dogear: ignoring DOGEAR_BASE_URL "${raw}": not a valid http(s) address`);
    return null;
  }
}

export const config = {
  version: env('DOGEAR_VERSION', 'dev'),
  port: int('PORT', 3643, 1, 65535),
  host: env('HOST', '0.0.0.0'),
  configDir: path.resolve(env('DOGEAR_CONFIG', '/config')),
  notesDir: path.resolve(env('DOGEAR_NOTES', '/notes')),
  baseUrl: baseUrl(),
  /** Comma-separated IPs/CIDRs, or presets understood by proxy-addr. */
  trustedProxies: env('DOGEAR_TRUSTED_PROXIES', 'loopback,linklocal,uniquelocal')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  hsts: bool('DOGEAR_HSTS', false),
  adminUser: env('DOGEAR_ADMIN_USER'),
  adminPassword: env('DOGEAR_ADMIN_PASSWORD'),
  maxUploadBytes: int('DOGEAR_MAX_UPLOAD_MB', 50, 1, 2048) * 1024 * 1024,
  watchPolling: bool('DOGEAR_WATCH_POLLING', false),
  rescanMinutes: int('DOGEAR_RESCAN_MINUTES', 10, 0, 1440),
  sessionDays: int('DOGEAR_SESSION_DAYS', 30, 1, 365),
  trashDays: int('DOGEAR_TRASH_DAYS', 30, 1, 3650),
  logLevel: env('DOGEAR_LOG_LEVEL', 'info'),
  /** For tests: skip the file watcher. */
  noWatch: bool('DOGEAR_NO_WATCH', false),
};

export type Config = typeof config;
