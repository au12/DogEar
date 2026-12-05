let csrf: string | null = null;
let onSignedOut: (() => void) | null = null;
let onBadCsrf: (() => void) | null = null;

export function setCsrf(token: string | null): void {
  csrf = token;
}

export function getCsrf(): string | null {
  return csrf;
}

export function setSignedOutHandler(fn: () => void): void {
  onSignedOut = fn;
}

export function setBadCsrfHandler(fn: () => void): void {
  onBadCsrf = fn;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

/** True for failures that mean "no connection" rather than "the server said no". */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof ApiError && (err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504));
}

export async function api<T = any>(method: string, url: string, body?: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'dogear' };
  if (csrf) headers['X-DogEar-CSRF'] = csrf;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', signal: ctrl.signal, cache: 'no-store' });
  } catch (err) {
    throw err instanceof DOMException && err.name === 'AbortError' ? new TypeError('timeout') : err;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let data: { error?: string; code?: string } | null = null;
    try {
      data = await res.json();
    } catch {
      /* not json */
    }
    const err = new ApiError(data?.error ?? (res.status >= 500 ? 'The server had a problem' : res.statusText), res.status, data?.code);
    if (res.status === 401 && data?.code === 'signed-out') onSignedOut?.();
    if (res.status === 403 && data?.code === 'bad-csrf') onBadCsrf?.();
    throw err;
  }
  if (res.status === 204) return null as T;
  const type = res.headers.get('content-type') ?? '';
  return (type.includes('application/json') ? res.json() : res.text()) as Promise<T>;
}
