import { useEffect } from 'preact/hooks';
import { api, isNetworkError, setBadCsrfHandler, setCsrf, setSignedOutHandler } from '../lib/api';
import { resetSocket, setSessionEndedHandler } from '../lib/docs';
import { auth, folders, me, myRoot, require2fa, toast, trashDays, version, type User } from '../lib/state';
import { listView, mobilePane, navigate, openNote, screen } from '../lib/router';
import { createNote, loadLocal, setSessionRefresher, startSync, stopSync } from '../lib/sync';
import { cls } from '../lib/util';
import { EnrollScreen, InviteScreen, LoginScreen, MfaScreen, SetupScreen } from './Auth';
import { Sidebar, navOpen, newNoteIn } from './Sidebar';
import { NoteList } from './NoteList';
import { NotePane } from './NotePane';
import { Palette } from './Palette';
import { HistoryDialog, MoveDialog, ShareDialog } from './Dialogs';
import { SettingsView } from './Settings';
import { AdminView } from './Admin';
import { AskHost, MenuHost, Spinner, Toasts } from './ui';
import { openPalette } from './actions';

interface AuthState {
  needsSetup: boolean;
  session: 'full' | 'mfa' | 'enroll' | null;
  csrf: string | null;
  user: User | null;
  require2fa: boolean;
  trashDays?: number;
  version: string;
}

function setMe(u: User) {
  me.value = u;
  localStorage.setItem('dogear.me', JSON.stringify(u));
  document.documentElement.style.setProperty('--me', u.color);
}

let refreshing: Promise<boolean> | null = null;

/** Re-reads the session (after starting offline, or when the request token went stale). */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const s = await api<AuthState>('GET', '/api/auth/state');
      setCsrf(s.csrf);
      if (s.session === 'full' && s.user) {
        setMe(s.user);
        resetSocket();
        return true;
      }
      endSession();
      return false;
    } catch {
      return false;
    } finally {
      setTimeout(() => (refreshing = null), 0);
    }
  })();
  return refreshing;
}

function endSession() {
  if (auth.value !== 'ready') return;
  stopSync();
  resetSocket();
  setCsrf(null);
  auth.value = 'signed-out';
  toast('You were signed out. Sign in again to keep going; nothing on this device was lost.', { ms: 8000 });
}

async function enterApp() {
  await loadLocal(me.value!.id);
  auth.value = 'ready';
  startSync();
  const scr = screen.value;
  if (scr.kind === 'invite' || scr.kind === 'setup') navigate({ kind: 'notes', noteId: null }, { replace: true });
  const warn = sessionStorage.getItem('dogear.recoveryWarning');
  if (warn !== null) {
    sessionStorage.removeItem('dogear.recoveryWarning');
    toast(`Only ${warn} recovery code${warn === '1' ? '' : 's'} left. Make new ones in Settings.`, { ms: 9000 });
  }
}

async function boot() {
  setSignedOutHandler(endSession);
  setSessionEndedHandler(() => void refreshSession());
  setBadCsrfHandler(() => void refreshSession());
  setSessionRefresher(refreshSession);
  try {
    const s = await api<AuthState>('GET', '/api/auth/state');
    setCsrf(s.csrf);
    version.value = s.version;
    trashDays.value = s.trashDays ?? 30;
    require2fa.value = s.require2fa;
    if (s.needsSetup) auth.value = 'setup';
    else if (s.session === 'full' && s.user) {
      setMe(s.user);
      await enterApp();
    } else if (s.session === 'mfa') auth.value = 'mfa';
    else if (s.session === 'enroll' && s.user) {
      me.value = s.user;
      auth.value = 'enroll';
    } else auth.value = 'signed-out';
  } catch (err) {
    // No connection: open what's on this device.
    const cached = localStorage.getItem('dogear.me');
    if (isNetworkError(err) && cached) {
      setMe(JSON.parse(cached) as User);
      await enterApp();
    } else auth.value = 'signed-out';
  }
}

async function signedIn() {
  const s = await api<AuthState>('GET', '/api/auth/state');
  setCsrf(s.csrf);
  require2fa.value = s.require2fa;
  version.value = s.version;
  trashDays.value = s.trashDays ?? 30;
  if (s.session === 'full' && s.user) {
    setMe(s.user);
    resetSocket();
    await enterApp();
  } else if (s.session === 'enroll') auth.value = 'enroll';
  else if (s.session === 'mfa') auth.value = 'mfa';
  else auth.value = 'signed-out';
}

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || !!t.closest('.cm-editor');
}

function quickNote() {
  const lv = listView.value;
  const target = lv.kind === 'folder' && folders.value.get(lv.id)?.access !== 'read' ? lv.id : myRoot.value?.id;
  if (target) void newNoteIn(target);
}

function Shell() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The editor has its own meaning for some keys (Ctrl K adds a link there).
      if (e.defaultPrevented) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && (key === 'k' || key === 'p') && !e.shiftKey) {
        e.preventDefault();
        openPalette();
      } else if (mod && e.altKey && e.code === 'KeyN') {
        e.preventDefault();
        quickNote();
      } else if (mod && key === 's') {
        e.preventDefault();
        toast('DogEar saves as you type.', { ms: 2000 });
      } else if (!mod && !e.altKey && !isTyping(e) && !document.querySelector('dialog[open]')) {
        if (key === 'n') {
          e.preventDefault();
          quickNote();
        } else if (key === '/') {
          e.preventDefault();
          openPalette();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    // Home-screen shortcut and the Android share sheet.
    const params = new URLSearchParams(location.search);
    if (params.get('new') === '1') {
      history.replaceState(null, '', '/');
      quickNote();
    } else if (location.pathname === '/share') {
      const title = params.get('title') ?? '';
      const text = [params.get('text'), params.get('url')].filter(Boolean).join('\n\n');
      history.replaceState(null, '', '/');
      const root = myRoot.value;
      if (root) void createNote(root.id, { title: title || 'Shared', text }).then((id) => openNote(id));
    }
    const signedOut = () => endSession();
    window.addEventListener('dogear:signed-out', signedOut);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('dogear:signed-out', signedOut);
    };
  }, []);
  const scr = screen.value;
  const wide = scr.kind === 'settings' || scr.kind === 'admin';
  return (
    <div class={cls('shell', wide && 'shell-wide')} data-pane={mobilePane.value} data-nav-open={navOpen.value ? 'true' : 'false'}>
      <Sidebar />
      <div class="scrim" onClick={() => (navOpen.value = false)} aria-hidden="true" />
      {scr.kind === 'settings' ? (
        <SettingsView section={scr.section} />
      ) : scr.kind === 'admin' ? (
        <AdminView section={scr.section} />
      ) : (
        <>
          <NoteList />
          <NotePane />
        </>
      )}
      <Palette />
      <ShareDialog />
      <MoveDialog />
      <HistoryDialog />
    </div>
  );
}

export function App() {
  useEffect(() => {
    void boot();
  }, []);
  const scr = screen.value;
  let body;
  if (scr.kind === 'invite') body = <InviteScreen token={scr.token} onDone={() => void signedIn()} />;
  else {
    switch (auth.value) {
      case 'loading':
        body = (
          <div class="boot">
            <Spinner />
          </div>
        );
        break;
      case 'setup':
        body = <SetupScreen onDone={() => void signedIn()} />;
        break;
      case 'signed-out':
        body = <LoginScreen onDone={() => void signedIn()} />;
        break;
      case 'mfa':
        body = <MfaScreen onDone={() => void signedIn()} />;
        break;
      case 'enroll':
        body = <EnrollScreen onDone={() => void signedIn()} />;
        break;
      default:
        body = <Shell />;
    }
  }
  return (
    <>
      {body}
      <AskHost />
      <MenuHost />
      <Toasts />
    </>
  );
}

void openNote;
