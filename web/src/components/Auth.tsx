import { useEffect, useState } from 'preact/hooks';
import { ApiError, api, setCsrf } from '../lib/api';
import { auth } from '../lib/state';
import { Logo, Spinner } from './ui';

function Sheet({ children }: { children: preact.ComponentChildren }) {
  return (
    <main class="auth">
      <div class="auth-sheet">
        <div class="brand">
          <Logo size={30} />
          DogEar
        </div>
        {children}
      </div>
    </main>
  );
}

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return "Can't reach DogEar. Check your connection.";
}

export function LoginScreen({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState(localStorage.getItem('dogear.lastUser') ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ next: string; csrf: string }>('POST', '/api/auth/login', { username, password });
      setCsrf(r.csrf);
      localStorage.setItem('dogear.lastUser', username.trim().toLowerCase());
      if (r.next === 'mfa') auth.value = 'mfa';
      else if (r.next === 'enroll') auth.value = 'enroll';
      else onDone();
    } catch (err) {
      setError(errorText(err));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet>
      <h1>Sign in</h1>
      <p class="lede">Your notes, and the ones you share.</p>
      <form onSubmit={submit}>
        <label class="field">
          <span>Username</span>
          <input
            class="input"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellcheck={false}
            required
            value={username}
            onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
            autoFocus={!username}
          />
        </label>
        <label class="field">
          <span>Password</span>
          <input
            class="input"
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
            autoFocus={!!username}
          />
        </label>
        {error && <p class="error-text" role="alert">{error}</p>}
        <button class="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p class="auth-foot">Forgot your password? Ask whoever runs this DogEar for a reset link.</p>
    </Sheet>
  );
}

export function MfaScreen({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e?: Event) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await api<{ next: string; csrf: string; recoveryCodesLeft?: number }>('POST', '/api/auth/mfa', { code, recovery });
      setCsrf(r.csrf);
      if (r.recoveryCodesLeft !== undefined && r.recoveryCodesLeft <= 3) {
        sessionStorage.setItem('dogear.recoveryWarning', String(r.recoveryCodesLeft));
      }
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'signed-out') {
        auth.value = 'signed-out';
        return;
      }
      setError(errorText(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet>
      <h1>{recovery ? 'Use a recovery code' : 'Enter your code'}</h1>
      <p class="lede">{recovery ? 'Each recovery code works once.' : 'Open your authenticator app and enter the 6-digit code for DogEar.'}</p>
      <form onSubmit={submit}>
        <label class="field">
          <span class="sr-only">{recovery ? 'Recovery code' : 'Code'}</span>
          <input
            class="input input-code"
            inputMode={recovery ? 'text' : 'numeric'}
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellcheck={false}
            maxLength={recovery ? 20 : 6}
            placeholder={recovery ? 'xxxxx-xxxxx' : '000000'}
            value={code}
            autoFocus
            onInput={(e) => {
              const v = (e.target as HTMLInputElement).value;
              const clean = recovery ? v : v.replace(/\D/g, '');
              setCode(clean);
              if (!recovery && clean.length === 6) setTimeout(() => void submit(), 0);
            }}
          />
        </label>
        {error && <p class="error-text" role="alert">{error}</p>}
        <button class="btn btn-primary btn-block" disabled={busy || !code}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
      </form>
      <p class="auth-foot">
        <button
          class="link-btn"
          onClick={() => {
            setRecovery(!recovery);
            setCode('');
            setError('');
          }}
        >
          {recovery ? 'Use your authenticator app instead' : 'Lost your phone? Use a recovery code'}
        </button>
      </p>
    </Sheet>
  );
}

/** Turning on two-step sign-in: scan, confirm a code, save recovery codes. Used at sign-in and in settings. */
export function TotpSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [info, setInfo] = useState<{ secret: string; qrSvg: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ secret: string; qrSvg: string }>('POST', '/api/me/totp/begin')
      .then(setInfo)
      .catch((err) => setError(errorText(err)));
  }, []);
  if (codes) {
    return (
      <div>
        <p>
          <strong>Two-step sign-in is on.</strong> Save these recovery codes somewhere safe, like a password manager. Each one gets you in once if you lose
          your phone.
        </p>
        <div class="codes">
          {codes.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <div class="row">
          <button class="btn" onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>
            Copy codes
          </button>
          <button
            class="btn"
            onClick={() => {
              const blob = new Blob([`DogEar recovery codes\n\n${codes.join('\n')}\n`], { type: 'text/plain' });
              const a = document.createElement('a');
              a.href = URL.createObjectURL(blob);
              a.download = 'dogear-recovery-codes.txt';
              a.click();
              URL.revokeObjectURL(a.href);
            }}
          >
            Download
          </button>
          <span class="grow" />
          <button class="btn btn-primary" onClick={onDone}>
            I saved them
          </button>
        </div>
      </div>
    );
  }
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ recoveryCodes: string[]; csrf?: string }>('POST', '/api/me/totp/enable', { code });
      if (r.csrf) setCsrf(r.csrf);
      setCodes(r.recoveryCodes);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit}>
      <p>Scan this with an authenticator app (1Password, Bitwarden, Google Authenticator, Aegis…), then enter the code it shows.</p>
      <div class="row" style={{ alignItems: 'flex-start', marginBottom: '16px' }}>
        <div class="qr">{info ? <img alt="QR code for your authenticator app" src={`data:image/svg+xml;base64,${btoa(info.qrSvg)}`} /> : <Spinner />}</div>
        <div class="grow" style={{ minWidth: '180px' }}>
          <p class="hint" style={{ marginTop: 0 }}>
            Can't scan? Enter this key instead:
          </p>
          <div class="secret">{info?.secret.replace(/(.{4})/g, '$1 ').trim() ?? '…'}</div>
        </div>
      </div>
      <label class="field">
        <span>Code from the app</span>
        <input
          class="input input-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onInput={(e) => setCode((e.target as HTMLInputElement).value.replace(/\D/g, ''))}
          placeholder="000000"
        />
      </label>
      {error && <p class="error-text" role="alert">{error}</p>}
      <div class="row">
        {onCancel && (
          <button type="button" class="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
        <span class="grow" />
        <button class="btn btn-primary" disabled={busy || code.length !== 6 || !info}>
          Turn on
        </button>
      </div>
    </form>
  );
}

export function EnrollScreen({ onDone }: { onDone: () => void }) {
  return (
    <Sheet>
      <h1>Set up two-step sign-in</h1>
      <p class="lede">This DogEar asks everyone to confirm sign-ins with a code from their phone.</p>
      <TotpSetup onDone={onDone} />
    </Sheet>
  );
}

export function SetupScreen({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ code: '', displayName: '', username: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: Event) => setForm({ ...form, [k]: (e.target as HTMLInputElement).value });
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ next: string; csrf: string }>('POST', '/api/setup', form);
      setCsrf(r.csrf);
      localStorage.setItem('dogear.lastUser', form.username.trim().toLowerCase());
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet>
      <h1>Welcome</h1>
      <p class="lede">Create the first account. It can invite everyone else.</p>
      <form onSubmit={submit}>
        <label class="field">
          <span>Setup code</span>
          <input class="input" required autoFocus value={form.code} onInput={set('code')} placeholder="XXXX-XXXX-XXXX" autoCapitalize="characters" spellcheck={false} />
          <small>It's printed in the container log when DogEar starts for the first time.</small>
        </label>
        <label class="field">
          <span>Your name</span>
          <input class="input" required value={form.displayName} onInput={set('displayName')} autoComplete="name" />
        </label>
        <label class="field">
          <span>Username</span>
          <input class="input" required value={form.username} onInput={set('username')} autoComplete="username" autoCapitalize="none" spellcheck={false} pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{1,31}" />
          <small>Your notes live in a folder with this name.</small>
        </label>
        <label class="field">
          <span>Password</span>
          <input class="input" type="password" required minLength={10} value={form.password} onInput={set('password')} autoComplete="new-password" />
          <small>At least 10 characters.</small>
        </label>
        {error && <p class="error-text" role="alert">{error}</p>}
        <button class="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Creating…' : 'Create account'}
        </button>
      </form>
    </Sheet>
  );
}

export function InviteScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const [info, setInfo] = useState<{ kind: string; username: string; displayName: string } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!token) {
      setLoadError('This link is incomplete. Copy the whole link and try again.');
      return;
    }
    api<{ kind: string; username: string; displayName: string }>('GET', `/api/invite/${encodeURIComponent(token)}`)
      .then((r) => {
        setInfo(r);
        setDisplayName(r.displayName);
      })
      .catch((err) => setLoadError(errorText(err)));
  }, [token]);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (password !== confirm) {
      setError("The passwords don't match");
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await api<{ next: string; csrf: string }>('POST', '/api/invite', { token, password, displayName });
      setCsrf(r.csrf);
      if (info) localStorage.setItem('dogear.lastUser', info.username);
      history.replaceState(null, '', '/');
      if (r.next === 'mfa') auth.value = 'mfa';
      else if (r.next === 'enroll') auth.value = 'enroll';
      else onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  if (loadError)
    return (
      <Sheet>
        <h1>That link didn't work</h1>
        <p class="lede">{loadError}</p>
        <a class="btn btn-block" href="/">
          Go to sign in
        </a>
      </Sheet>
    );
  if (!info)
    return (
      <Sheet>
        <Spinner />
      </Sheet>
    );
  const invite = info.kind === 'invite';
  return (
    <Sheet>
      <h1>{invite ? `Hi ${info.displayName}` : 'Choose a new password'}</h1>
      <p class="lede">
        {invite ? (
          <>
            Choose a password to finish setting up <strong>{info.username}</strong>.
          </>
        ) : (
          <>
            For <strong>{info.username}</strong>. You'll be signed out everywhere else.
          </>
        )}
      </p>
      <form onSubmit={submit}>
        {invite && (
          <label class="field">
            <span>Your name</span>
            <input class="input" value={displayName} onInput={(e) => setDisplayName((e.target as HTMLInputElement).value)} autoComplete="name" />
          </label>
        )}
        <input type="text" name="username" autoComplete="username" value={info.username} hidden readOnly />
        <label class="field">
          <span>Password</span>
          <input class="input" type="password" required minLength={10} autoFocus value={password} onInput={(e) => setPassword((e.target as HTMLInputElement).value)} autoComplete="new-password" />
          <small>At least 10 characters.</small>
        </label>
        <label class="field">
          <span>Type it again</span>
          <input class="input" type="password" required value={confirm} onInput={(e) => setConfirm((e.target as HTMLInputElement).value)} autoComplete="new-password" />
        </label>
        {error && <p class="error-text" role="alert">{error}</p>}
        <button class="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Saving…' : invite ? 'Finish setting up' : 'Save password'}
        </button>
      </form>
    </Sheet>
  );
}
