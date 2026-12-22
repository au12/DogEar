import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ArrowLeft, Monitor, Smartphone } from 'lucide-preact';
import { api, ApiError } from '../lib/api';
import { me, pendingChanges, toast, trashDays, version } from '../lib/state';
import { navigate, openNote } from '../lib/router';
import { filesState, isInstalled } from '../lib/files';
import { KEEP_OFFLINE_KEY, docSync, forceFullSync, keepOffline } from '../lib/sync';
import { formatBytes, fullTime, relTime } from '../lib/util';
import { TotpSetup } from './Auth';
import { Avatar, Modal, confirmDialog } from './ui';
import { applyAppearance, appearance, type Appearance } from '../lib/appearance';

const COLORS = ['#c2410c', '#6741d9', '#1864ab', '#c2255c', '#0b7285', '#a15c07', '#2b8a3e', '#862e9c'];
const SECTIONS: Array<[string, string]> = [
  ['account', 'Account'],
  ['security', 'Sign-in and security'],
  ['appearance', 'Appearance'],
  ['offline', 'Offline'],
  ['about', 'About'],
];

function errorText(err: unknown) {
  return err instanceof ApiError ? err.message : "Can't reach DogEar right now.";
}

function Account() {
  const user = me.value!;
  const [name, setName] = useState(user.displayName);
  const [pw, setPw] = useState({ current: '', next: '', again: '' });
  const [pwError, setPwError] = useState('');
  const saveName = async () => {
    if (!name.trim() || name === user.displayName) return;
    try {
      me.value = await api('PATCH', '/api/me', { displayName: name });
      toast('Name saved.');
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    }
  };
  const setColor = async (color: string) => {
    try {
      me.value = await api('PATCH', '/api/me', { color });
      document.documentElement.style.setProperty('--me', color);
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    }
  };
  const changePassword = async (e: Event) => {
    e.preventDefault();
    setPwError('');
    if (pw.next !== pw.again) return setPwError("The new passwords don't match");
    try {
      const r = await api<{ signedOutOthers: number }>('POST', '/api/me/password', { current: pw.current, next: pw.next });
      setPw({ current: '', next: '', again: '' });
      toast(r.signedOutOthers ? `Password changed. Signed out ${r.signedOutOthers} other session${r.signedOutOthers === 1 ? '' : 's'}.` : 'Password changed.');
    } catch (err) {
      setPwError(errorText(err));
    }
  };
  return (
    <>
      <div class="card">
        <div class="row" style={{ marginBottom: '14px' }}>
          <Avatar person={user} large />
          <div class="grow">
            <h3>{user.displayName}</h3>
            <span class="hint">
              Signed in as <strong>{user.username}</strong>. Your notes live in the <code>{user.username}</code> folder.
            </span>
          </div>
        </div>
        <label class="field">
          <span>Name</span>
          <div class="row">
            <input class="input grow" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} onBlur={() => void saveName()} />
          </div>
          <small>Shown to people you share with, and next to your cursor.</small>
        </label>
        <div class="field">
          <span>Your colour</span>
          <div class="row" style={{ gap: '8px' }}>
            {COLORS.map((c) => (
              <button
                key={c}
                class="avatar avatar-l"
                style={{ '--c': c, outline: user.color === c ? '2px solid var(--ink)' : 'none', outlineOffset: '2px', border: 0 }}
                aria-label={`Use colour ${c}`}
                aria-pressed={user.color === c}
                onClick={() => void setColor(c)}
              >
                {user.color === c ? '✓' : ''}
              </button>
            ))}
          </div>
          <small>Your cursor, your dog-ears and your initials use it.</small>
        </div>
      </div>
      <h2>Password</h2>
      <form class="card" onSubmit={changePassword}>
        <input type="text" autoComplete="username" value={user.username} hidden readOnly />
        <label class="field">
          <span>Current password</span>
          <input class="input" type="password" autoComplete="current-password" required value={pw.current} onInput={(e) => setPw({ ...pw, current: (e.target as HTMLInputElement).value })} />
        </label>
        <label class="field">
          <span>New password</span>
          <input class="input" type="password" autoComplete="new-password" required minLength={10} value={pw.next} onInput={(e) => setPw({ ...pw, next: (e.target as HTMLInputElement).value })} />
          <small>At least 10 characters. Changing it signs you out everywhere else.</small>
        </label>
        <label class="field">
          <span>New password again</span>
          <input class="input" type="password" autoComplete="new-password" required value={pw.again} onInput={(e) => setPw({ ...pw, again: (e.target as HTMLInputElement).value })} />
        </label>
        {pwError && <p class="error-text">{pwError}</p>}
        <button class="btn btn-primary">Change password</button>
      </form>
    </>
  );
}

interface SessionInfo {
  id: string;
  current: boolean;
  createdMs: number;
  lastSeenMs: number;
  ip: string | null;
  userAgent: string | null;
}

function deviceName(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

function Security() {
  const user = me.value!;
  const [setup, setSetup] = useState(false);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [disable, setDisable] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [form, setForm] = useState({ password: '', code: '' });
  const [err, setErr] = useState('');
  const loadSessions = () =>
    api<SessionInfo[]>('GET', '/api/me/sessions')
      .then(setSessions)
      .catch(() => undefined);
  useEffect(() => {
    void loadSessions();
  }, []);
  const refreshMe = async () => {
    me.value = await api('GET', '/api/me');
  };
  const doDisable = async (e: Event) => {
    e.preventDefault();
    setErr('');
    try {
      await api('POST', '/api/me/totp/disable', form);
      await refreshMe();
      setDisable(false);
      setForm({ password: '', code: '' });
      toast('Two-step sign-in is off.');
    } catch (e2) {
      setErr(errorText(e2));
    }
  };
  const newCodes = async (e: Event) => {
    e.preventDefault();
    setErr('');
    try {
      const r = await api<{ recoveryCodes: string[] }>('POST', '/api/me/recovery-codes', { password: form.password });
      setCodes(r.recoveryCodes);
      setForm({ password: '', code: '' });
      await refreshMe();
    } catch (e2) {
      setErr(errorText(e2));
    }
  };
  const [askCodes, setAskCodes] = useState(false);
  return (
    <>
      <div class="card">
        <h3>Two-step sign-in</h3>
        {user.totpEnabled ? (
          <>
            <p>
              On. Signing in asks for a code from your authenticator app. You have <strong>{user.recoveryCodesLeft}</strong> unused recovery code
              {user.recoveryCodesLeft === 1 ? '' : 's'}.
            </p>
            <div class="row">
              <button class="btn" onClick={() => setAskCodes(true)}>
                New recovery codes
              </button>
              <button class="btn btn-danger" onClick={() => setDisable(true)}>
                Turn off
              </button>
            </div>
          </>
        ) : setup ? (
          <TotpSetup
            onCancel={() => setSetup(false)}
            onDone={() => {
              setSetup(false);
              void refreshMe();
            }}
          />
        ) : (
          <>
            <p>Off. Turn it on so a stolen password isn't enough to get into your notes from the internet.</p>
            <button class="btn btn-primary" onClick={() => setSetup(true)}>
              Turn on two-step sign-in
            </button>
          </>
        )}
      </div>
      <h2>Where you're signed in</h2>
      <div class="card">
        {sessions.map((s) => (
          <div class="share-row" key={s.id}>
            {/iPhone|Android|iPad/.test(s.userAgent ?? '') ? <Smartphone size={20} aria-hidden="true" /> : <Monitor size={20} aria-hidden="true" />}
            <div class="who">
              <strong>
                {deviceName(s.userAgent)} {s.current && <span class="badge">This device</span>}
              </strong>
              <span title={fullTime(s.lastSeenMs)}>
                {s.ip ?? 'unknown address'}, active {relTime(s.lastSeenMs).toLowerCase()}
              </span>
            </div>
            {!s.current && (
              <button
                class="btn btn-small"
                onClick={() =>
                  void api('DELETE', `/api/me/sessions/${s.id}`)
                    .then(loadSessions)
                    .then(() => toast('Signed out that device.'))
                }
              >
                Sign out
              </button>
            )}
          </div>
        ))}
        {sessions.length > 1 && (
          <div class="row" style={{ marginTop: '12px' }}>
            <button
              class="btn"
              onClick={() =>
                void confirmDialog({ title: 'Sign out everywhere else?', confirm: 'Sign out others' }).then(async (ok) => {
                  if (!ok) return;
                  await api('POST', '/api/me/sessions/revoke-others');
                  await loadSessions();
                  toast('Signed out everywhere else.');
                })
              }
            >
              Sign out everywhere else
            </button>
          </div>
        )}
      </div>
      {disable && (
        <Modal title="Turn off two-step sign-in" onClose={() => setDisable(false)}>
          <form onSubmit={doDisable}>
            <input type="text" autoComplete="username" value={user.username} hidden readOnly />
            <label class="field">
              <span>Password</span>
              <input class="input" type="password" autoComplete="current-password" required autoFocus value={form.password} onInput={(e) => setForm({ ...form, password: (e.target as HTMLInputElement).value })} />
            </label>
            <label class="field">
              <span>Code from your app, or a recovery code</span>
              <input class="input" required autoComplete="one-time-code" value={form.code} onInput={(e) => setForm({ ...form, code: (e.target as HTMLInputElement).value })} />
            </label>
            {err && <p class="error-text">{err}</p>}
            <div class="modal-foot" style={{ padding: '10px 0 14px' }}>
              <button type="button" class="btn" onClick={() => setDisable(false)}>
                Cancel
              </button>
              <button class="btn btn-danger">Turn off</button>
            </div>
          </form>
        </Modal>
      )}
      {(askCodes || codes) && (
        <Modal
          title="New recovery codes"
          onClose={() => {
            setAskCodes(false);
            setCodes(null);
          }}
        >
          {codes ? (
            <>
              <p>Your old codes no longer work. Save these somewhere safe.</p>
              <div class="codes">
                {codes.map((c) => (
                  <span key={c}>{c}</span>
                ))}
              </div>
              <div class="modal-foot" style={{ padding: '6px 0 14px' }}>
                <button class="btn" onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>
                  Copy
                </button>
                <button
                  class="btn btn-primary"
                  onClick={() => {
                    setAskCodes(false);
                    setCodes(null);
                  }}
                >
                  I saved them
                </button>
              </div>
            </>
          ) : (
            <form onSubmit={newCodes}>
              <p>Making new codes retires the old ones.</p>
              <input type="text" autoComplete="username" value={user.username} hidden readOnly />
              <label class="field">
                <span>Password</span>
                <input class="input" type="password" autoComplete="current-password" required autoFocus value={form.password} onInput={(e) => setForm({ ...form, password: (e.target as HTMLInputElement).value })} />
              </label>
              {err && <p class="error-text">{err}</p>}
              <div class="modal-foot" style={{ padding: '6px 0 14px' }}>
                <button class="btn btn-primary">Make new codes</button>
              </div>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}

function AppearancePanel() {
  const a = appearance.value;
  const set = (patch: Partial<Appearance>) => applyAppearance({ ...a, ...patch });
  const seg = <K extends keyof Appearance>(key: K, options: Array<[Appearance[K], string]>) => (
    <div class="seg" role="group">
      {options.map(([v, label]) => (
        <button key={String(v)} aria-pressed={a[key] === v} onClick={() => set({ [key]: v } as Partial<Appearance>)}>
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <div class="card">
      <div class="field">
        <span>Theme</span>
        {seg('theme', [
          ['system', 'Match device'],
          ['light', 'Light'],
          ['dark', 'Dark'],
        ])}
      </div>
      <div class="field">
        <span>Text size in notes</span>
        {seg('size', [
          ['small', 'Smaller'],
          ['medium', 'Medium'],
          ['large', 'Larger'],
        ])}
      </div>
      <div class="field">
        <span>Line length</span>
        {seg('width', [
          ['narrow', 'Comfortable'],
          ['wide', 'Wide'],
        ])}
      </div>
      <div class="field">
        <span>Note position</span>
        {seg('align', [
          ['left', 'Left'],
          ['center', 'Centered'],
        ])}
        <small>Where a note sits on a wide screen. These settings apply on this device.</small>
      </div>
    </div>
  );
}

function OfflinePanel() {
  const [keep, setKeep] = useState(keepOffline());
  const [est, setEst] = useState<{ usage?: number; quota?: number } | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const files = filesState.value;
  useEffect(() => {
    void navigator.storage?.estimate?.().then(setEst);
    void navigator.storage?.persisted?.().then(setPersisted);
  }, []);
  return (
    <>
      <div class="card">
        <label class="switch">
          <input
            type="checkbox"
            checked={keep}
            onChange={(e) => {
              const on = (e.target as HTMLInputElement).checked;
              setKeep(on);
              localStorage.setItem(KEEP_OFFLINE_KEY, on ? '1' : '0');
              if (on) {
                void navigator.storage?.persist?.().then(setPersisted);
                void docSync();
              }
            }}
          />
          <span class="track" />
          Keep every note on this device
        </label>
        <p class="hint" style={{ marginTop: '10px' }}>
          With this on, you can open and edit any note without a connection. Changes go to the server, and come back from it, as soon as you're online.
          {isInstalled() ? ' Every picture and file in your notes is kept too.' : ' Install DogEar as an app to keep every picture and file too; in a browser tab, only the ones you\'ve looked at are kept.'}{' '}
          Off: only what you've opened is kept.
        </p>
      </div>
      <div class="card">
        <h3>On this device</h3>
        <p>
          {est?.usage !== undefined ? `${formatBytes(est.usage)} used` : 'Storage size unknown'}
          {persisted === true ? ', protected from automatic clean-up.' : persisted === false ? '. The browser may clear it when space runs low; installing DogEar as an app helps.' : '.'}
        </p>
        {files && files.total > 0 && (
          <p>
            {files.have === files.total
              ? `Pictures and files: all ${files.total} are here.`
              : `Pictures and files: ${files.have} of ${files.total} are here${files.running ? ', getting the rest…' : files.full ? ". The browser won't give DogEar room for the rest." : '.'}`}
          </p>
        )}
        <p>{pendingChanges.value ? `${pendingChanges.value} change${pendingChanges.value === 1 ? '' : 's'} waiting to be sent.` : 'Nothing waiting to be sent.'}</p>
        <button
          class="btn"
          onClick={() =>
            void forceFullSync()
              .then(() => docSync())
              .then(() => toast('Synced.'))
          }
        >
          Sync now
        </button>
      </div>
    </>
  );
}

function About() {
  return (
    <div class="card">
      <h3>DogEar {version.value}</h3>
      <p>
        Every note is a Markdown file named after its title, in a folder per notebook, under your username in the notes folder. You can open, edit, back up
        or move those files with anything; DogEar notices.
      </p>
      <p>Deleted notes stay in the trash for {trashDays.value} days, and a note's earlier versions are kept in its history.</p>
      <p>
        <a href="https://github.com/au12/DogEar" target="_blank" rel="noopener noreferrer">
          Source and help on GitHub
        </a>
      </p>
    </div>
  );
}

export function SettingsView({ section }: { section: string }) {
  const sec = SECTIONS.some(([k]) => k === section) ? section : 'account';
  return (
    <main class="panel">
      <div class="panel-inner">
        <button class="btn btn-quiet btn-small" style={{ marginLeft: '-10px', marginBottom: '10px' }} onClick={() => openNote(localStorage.getItem('dogear.lastNote'))}>
          <ArrowLeft size={16} aria-hidden="true" /> Back to notes
        </button>
        <h1>Settings</h1>
        <p class="lede">For your account, and for this device.</p>
        <nav class="tabs" aria-label="Settings sections">
          {SECTIONS.map(([k, label]) => (
            <button key={k} aria-current={sec === k ? 'true' : undefined} onClick={() => navigate({ kind: 'settings', section: k }, { replace: true })}>
              {label}
            </button>
          ))}
        </nav>
        {sec === 'account' && <Account />}
        {sec === 'security' && <Security />}
        {sec === 'appearance' && <AppearancePanel />}
        {sec === 'offline' && <OfflinePanel />}
        {sec === 'about' && <About />}
      </div>
    </main>
  );
}
