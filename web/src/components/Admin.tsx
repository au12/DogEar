import { useEffect, useState } from 'preact/hooks';
import { ArrowLeft, Copy, Ellipsis, KeyRound, Link as LinkIcon, ShieldCheck, UserPlus, UserX } from 'lucide-preact';
import { api, ApiError } from '../lib/api';
import { me, require2fa, toast } from '../lib/state';
import { navigate, openNote } from '../lib/router';
import { fullTime, relTime } from '../lib/util';
import { Avatar, Modal, Spinner, confirmDialog, showMenu } from './ui';

interface AdminUser {
  id: number;
  username: string;
  displayName: string;
  role: 'admin' | 'user';
  color: string;
  disabled: boolean;
  totpEnabled: boolean;
  hasPassword: boolean;
  createdMs: number;
  lastSeenMs: number | null;
  pending: { kind: string; expiresMs: number } | null;
  notes: number;
}

function errorText(err: unknown) {
  return err instanceof ApiError ? err.message : "Can't reach DogEar right now.";
}

function LinkBox({ link, note }: { link: string; note: string }) {
  return (
    <>
      <p>{note}</p>
      <div class="linkbox">
        <input class="input" readOnly value={link} onFocus={(e) => (e.target as HTMLInputElement).select()} />
        <button class="btn" onClick={() => void navigator.clipboard?.writeText(link).then(() => toast('Link copied.'))}>
          <Copy size={15} aria-hidden="true" /> Copy
        </button>
      </div>
    </>
  );
}

function People() {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ displayName: '', username: '', role: 'user' });
  const [err, setErr] = useState('');
  const [link, setLink] = useState<{ title: string; link: string; note: string } | null>(null);
  const load = () =>
    api<AdminUser[]>('GET', '/api/admin/users')
      .then(setUsers)
      .catch((e) => toast(errorText(e), { tone: 'error' }));
  useEffect(() => {
    void load();
  }, []);

  const add = async (e: Event) => {
    e.preventDefault();
    setErr('');
    try {
      const r = await api<{ user: AdminUser; link: string; adoptedFolder: boolean }>('POST', '/api/admin/users', form);
      setAdding(false);
      setForm({ displayName: '', username: '', role: 'user' });
      await load();
      setLink({
        title: `Invite ${r.user.displayName}`,
        link: r.link,
        note: `Send this link to ${r.user.displayName}. It lets them choose a password and works once, for 7 days.${r.adoptedFolder ? ` The existing “${r.user.username}” folder in your notes folder became their notes.` : ''}`,
      });
    } catch (e2) {
      setErr(errorText(e2));
    }
  };

  const act = async (u: AdminUser, what: string) => {
    try {
      if (what === 'link') {
        const r = await api<{ kind: string; link: string }>('POST', `/api/admin/users/${u.id}/link`);
        setLink({
          title: r.kind === 'invite' ? `Invite ${u.displayName}` : `Password reset for ${u.displayName}`,
          link: r.link,
          note: r.kind === 'invite' ? 'A fresh invite link. Older links stop working.' : `This link lets ${u.displayName} choose a new password. It works once, for 2 days. Their current password keeps working until they use it.`,
        });
      } else if (what === '2fa') {
        if (!(await confirmDialog({ title: `Turn off two-step sign-in for ${u.displayName}?`, message: 'Do this if they lost their phone and their recovery codes. They are signed out everywhere.', confirm: 'Turn off', danger: true }))) return;
        await api('POST', `/api/admin/users/${u.id}/reset-2fa`);
        toast(`Two-step sign-in is off for ${u.displayName}.`);
      } else if (what === 'admin' || what === 'user') {
        await api('PATCH', `/api/admin/users/${u.id}`, { role: what });
      } else if (what === 'disable' || what === 'enable') {
        await api('PATCH', `/api/admin/users/${u.id}`, { disabled: what === 'disable' });
      } else if (what === 'remove') {
        if (
          !(await confirmDialog({
            title: `Remove ${u.displayName}?`,
            message: `They can't sign in any more and their shares end. Their files stay in the “${u.username}” folder; nothing is deleted from disk.`,
            confirm: 'Remove',
            danger: true,
          }))
        )
          return;
        await api('DELETE', `/api/admin/users/${u.id}`);
      }
      await load();
    } catch (e2) {
      toast(errorText(e2), { tone: 'error' });
    }
  };

  const menu = (e: MouseEvent, u: AdminUser) =>
    showMenu(e, [
      { label: u.hasPassword ? 'Make a password reset link' : 'Make a new invite link', icon: LinkIcon, run: () => void act(u, 'link') },
      { label: 'Turn off two-step sign-in', icon: KeyRound, run: () => void act(u, '2fa'), hidden: !u.totpEnabled },
      { label: u.role === 'admin' ? 'Make a regular member' : 'Make an admin', icon: ShieldCheck, run: () => void act(u, u.role === 'admin' ? 'user' : 'admin'), hidden: u.id === me.value?.id },
      { label: u.disabled ? 'Let them sign in again' : 'Stop them signing in', icon: UserX, run: () => void act(u, u.disabled ? 'enable' : 'disable'), hidden: u.id === me.value?.id },
      { divider: true, label: '', run: () => {}, hidden: u.id === me.value?.id },
      { label: 'Remove', danger: true, run: () => void act(u, 'remove'), hidden: u.id === me.value?.id },
    ]);

  return (
    <>
      <div class="row" style={{ marginBottom: '12px' }}>
        <p class="grow" style={{ margin: 0, color: 'var(--pencil)' }}>
          Everyone here has their own notes. They see each other's only through notebooks they share.
        </p>
        <button class="btn btn-primary" onClick={() => setAdding(true)}>
          <UserPlus size={16} aria-hidden="true" /> Add person
        </button>
      </div>
      {users === null ? (
        <Spinner />
      ) : (
        <div class="card" style={{ padding: '4px 16px' }}>
          {users.map((u) => (
            <div class="share-row" key={u.id}>
              <Avatar person={u} large />
              <div class="who">
                <strong>
                  {u.displayName} {u.role === 'admin' && <span class="badge">Admin</span>} {u.disabled && <span class="badge badge-warn">Can't sign in</span>}
                </strong>
                <span>
                  {u.username}, {u.notes} note{u.notes === 1 ? '' : 's'},{' '}
                  {!u.hasPassword ? (u.pending ? 'invited, not joined yet' : 'invite expired') : u.lastSeenMs ? `active ${relTime(u.lastSeenMs).toLowerCase()}` : 'not signed in lately'}
                  {u.hasPassword && (u.totpEnabled ? ', two-step on' : ', two-step off')}
                </span>
              </div>
              <button class="icon-btn" aria-label={`Options for ${u.displayName}`} aria-haspopup="menu" onClick={(e) => menu(e, u)}>
                <Ellipsis />
              </button>
            </div>
          ))}
        </div>
      )}
      {adding && (
        <Modal title="Add a person" onClose={() => setAdding(false)}>
          <form onSubmit={add}>
            <label class="field">
              <span>Name</span>
              <input class="input" required autoFocus value={form.displayName} onInput={(e) => setForm({ ...form, displayName: (e.target as HTMLInputElement).value })} />
            </label>
            <label class="field">
              <span>Username</span>
              <input
                class="input"
                required
                autoCapitalize="none"
                spellcheck={false}
                pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{1,31}"
                value={form.username}
                onInput={(e) => setForm({ ...form, username: (e.target as HTMLInputElement).value })}
              />
              <small>Their notes go in a folder with this name. If that folder already exists in your notes folder, it becomes theirs.</small>
            </label>
            <label class="switch" style={{ marginBottom: '8px' }}>
              <input type="checkbox" checked={form.role === 'admin'} onChange={(e) => setForm({ ...form, role: (e.target as HTMLInputElement).checked ? 'admin' : 'user' })} />
              <span class="track" />
              Admin (can add and manage people)
            </label>
            {err && <p class="error-text">{err}</p>}
            <div class="modal-foot" style={{ padding: '14px 0' }}>
              <button type="button" class="btn" onClick={() => setAdding(false)}>
                Cancel
              </button>
              <button class="btn btn-primary">Add and make invite link</button>
            </div>
          </form>
        </Modal>
      )}
      {link && (
        <Modal title={link.title} onClose={() => setLink(null)} footer={<button class="btn btn-primary" onClick={() => setLink(null)}>Done</button>}>
          <LinkBox link={link.link} note={link.note} />
        </Modal>
      )}
    </>
  );
}

function SecurityPanel() {
  const [busy, setBusy] = useState(false);
  const user = me.value!;
  const toggle = async (on: boolean) => {
    setBusy(true);
    try {
      const r = await api<{ require2fa: boolean }>('PATCH', '/api/admin/settings', { require2fa: on });
      require2fa.value = r.require2fa;
      toast(r.require2fa ? 'Everyone will be asked to set up two-step sign-in.' : 'Two-step sign-in is optional again.');
    } catch (e) {
      toast(errorText(e), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div class="card">
        <label class="switch">
          <input type="checkbox" checked={require2fa.value} disabled={busy} onChange={(e) => void toggle((e.target as HTMLInputElement).checked)} />
          <span class="track" />
          Require two-step sign-in for everyone
        </label>
        <p class="hint" style={{ marginTop: '10px' }}>
          People without it are walked through setting it up the next time they sign in.
          {!user.totpEnabled && ' Turn it on for yourself first, in Settings.'}
        </p>
      </div>
      <div class="card">
        <h3>Already in place</h3>
        <p>Passwords are hashed with argon2id. Sign-ins are rate limited per address and per account, and every failure is logged in a line fail2ban or CrowdSec can match:</p>
        <code class="secret" style={{ display: 'block' }}>
          dogear-security: authentication failure for "name" from 203.0.113.7
        </code>
        <p style={{ marginTop: '12px' }}>
          Requests from other sites are refused, the page allows no third-party scripts, and live editing only accepts connections from this address. Set{' '}
          <code>DOGEAR_BASE_URL</code> to the address you use through your reverse proxy.
        </p>
      </div>
    </>
  );
}

interface AuditRow {
  id: number;
  tsMs: number;
  username: string | null;
  ip: string | null;
  event: string;
  detail: string | null;
}

const EVENTS: Record<string, string> = {
  login: 'Signed in',
  'login.failed': 'Failed sign-in',
  setup: 'Set up DogEar',
  'invite.accepted': 'Joined',
  'password.reset': 'Reset password',
  'password.changed': 'Changed password',
  '2fa.enabled': 'Turned on two-step sign-in',
  '2fa.disabled': 'Turned off two-step sign-in',
  '2fa.recovery-codes': 'Made new recovery codes',
  '2fa.reset-by-admin': 'Turned off two-step sign-in for',
  'user.created': 'Added',
  'user.removed': 'Removed',
  'user.disabled': 'Stopped sign-ins for',
  'user.enabled': 'Allowed sign-ins for',
  'user.invite-link': 'Made an invite link for',
  'user.reset-link': 'Made a reset link for',
  'share.set': 'Shared a notebook',
  'share.removed': 'Stopped sharing a notebook',
  'sessions.revoked': 'Signed out other devices',
  'settings.require2fa.on': 'Required two-step sign-in',
  'import.joplin': 'Converted Joplin data',
  'settings.require2fa.off': 'Made two-step sign-in optional',
  rescan: 'Rescanned the notes folder',
};

function Activity() {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [more, setMore] = useState(true);
  const load = async (before?: number) => {
    const r = await api<AuditRow[]>('GET', `/api/admin/audit${before ? `?before=${before}` : ''}`);
    setRows((prev) => (before && prev ? [...prev, ...r] : r));
    setMore(r.length === 100);
  };
  useEffect(() => {
    void load().catch(() => setRows([]));
  }, []);
  if (!rows) return <Spinner />;
  return (
    <div class="card" style={{ padding: '6px 14px', overflowX: 'auto' }}>
      <table class="table">
        <thead>
          <tr>
            <th>When</th>
            <th>Who</th>
            <th>What</th>
            <th>From</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td class="muted" title={fullTime(r.tsMs)}>
                {relTime(r.tsMs)}
              </td>
              <td>{r.username ?? ''}</td>
              <td>
                {r.event === 'login.failed' ? <span class="badge badge-warn">{EVENTS[r.event]}</span> : (EVENTS[r.event] ?? r.event)}
                {r.detail && r.event !== 'login' && r.event !== 'login.failed' ? ` ${r.detail}` : ''}
              </td>
              <td class="muted">{r.ip ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {more && (
        <div class="row" style={{ padding: '10px 0' }}>
          <button class="btn btn-small" onClick={() => void load(rows[rows.length - 1]?.id)}>
            Older
          </button>
        </div>
      )}
    </div>
  );
}

function Maintenance() {
  const [busy, setBusy] = useState(false);
  return (
    <div class="card">
      <h3>Rescan the notes folder</h3>
      <p>DogEar watches the folder for changes and checks it again every few minutes. If you copied in a lot of files and want them now, rescan.</p>
      <button
        class="btn"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void api<Record<string, { added: number; changed: number; removed: number }>>('POST', '/api/admin/rescan')
            .then((r) => {
              const t = Object.values(r).reduce((a, b) => ({ added: a.added + b.added, changed: a.changed + b.changed, removed: a.removed + b.removed }), { added: 0, changed: 0, removed: 0 });
              toast(`Rescanned: ${t.added} new, ${t.changed} changed, ${t.removed} gone.`);
            })
            .catch((e) => toast(errorText(e), { tone: 'error' }))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? 'Scanning…' : 'Rescan now'}
      </button>
    </div>
  );
}

const SECTIONS: Array<[string, string]> = [
  ['people', 'People'],
  ['security', 'Security'],
  ['activity', 'Activity'],
  ['maintenance', 'Maintenance'],
];

export function AdminView({ section }: { section: string }) {
  if (me.value?.role !== 'admin') {
    return (
      <main class="panel">
        <div class="panel-inner">
          <h1>Admins only</h1>
        </div>
      </main>
    );
  }
  const sec = SECTIONS.some(([k]) => k === section) ? section : 'people';
  return (
    <main class="panel">
      <div class="panel-inner">
        <button class="btn btn-quiet btn-small" style={{ marginLeft: '-10px', marginBottom: '10px' }} onClick={() => openNote(localStorage.getItem('dogear.lastNote'))}>
          <ArrowLeft size={16} aria-hidden="true" /> Back to notes
        </button>
        <h1>People and security</h1>
        <p class="lede">Who can use this DogEar, and how they sign in.</p>
        <nav class="tabs" aria-label="Admin sections">
          {SECTIONS.map(([k, label]) => (
            <button key={k} aria-current={sec === k ? 'true' : undefined} onClick={() => navigate({ kind: 'admin', section: k }, { replace: true })}>
              {label}
            </button>
          ))}
        </nav>
        {sec === 'people' && <People />}
        {sec === 'security' && <SecurityPanel />}
        {sec === 'activity' && <Activity />}
        {sec === 'maintenance' && <Maintenance />}
      </div>
    </main>
  );
}
