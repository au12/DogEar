import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Folder as FolderIcon, Inbox } from 'lucide-preact';
import { api, ApiError } from '../lib/api';
import { TEXT, liveDoc } from '../lib/docs';
import { type Folder, type Person, childrenOf, folderLabel, folders, me, myRoot, notes, people, personName, sharedRoots, sharesOut, toast } from '../lib/state';
import { forceFullSync, moveFolder, moveNote, pull } from '../lib/sync';
import { fullTime, relTime } from '../lib/util';
import { historyDialog, moveDialog, shareDialog } from './actions';
import { Avatar, Modal, Spinner } from './ui';

// ---------------------------------------------------------------- sharing

export function ShareDialog() {
  const folderId = shareDialog.value;
  const folder = folderId ? folders.value.get(folderId) : undefined;
  const [shares, setShares] = useState<Array<{ userId: number; permission: 'read' | 'write' }> | null>(null);
  const [directory, setDirectory] = useState<Person[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!folderId) return;
    setShares(null);
    setError('');
    api<Array<{ userId: number; permission: 'read' | 'write' }>>('GET', `/api/folders/${folderId}/shares`)
      .then(setShares)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Sharing needs a connection.'));
    api<Person[]>('GET', '/api/people')
      .then(setDirectory)
      .catch(() => setDirectory([...people.value.values()]));
  }, [folderId]);
  if (!folderId || !folder) return null;
  const close = () => (shareDialog.value = null);
  const others = directory.filter((p) => p.id !== me.value?.id);
  // Shared through a notebook above this one?
  const inherited = new Map<number, { via: Folder; permission: string }>();
  for (let p = folder.parentId ? folders.value.get(folder.parentId) : undefined; p; p = p.parentId ? folders.value.get(p.parentId) : undefined) {
    for (const s of sharesOut.value) if (s.folderId === p.id && !inherited.has(s.userId)) inherited.set(s.userId, { via: p, permission: s.permission });
  }
  const set = async (userId: number, permission: string) => {
    try {
      const next =
        permission === 'none'
          ? await api<typeof shares>('DELETE', `/api/folders/${folder.id}/shares/${userId}`)
          : await api<typeof shares>('PUT', `/api/folders/${folder.id}/shares/${userId}`, { permission });
      setShares(next);
      void pull();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't change sharing", { tone: 'error' });
    }
  };
  return (
    <Modal title={`Share “${folderLabel(folder)}”`} onClose={close} footer={<button class="btn btn-primary" onClick={close}>Done</button>}>
      <p>Everything in this notebook is shared, including the notebooks inside it. People who can edit see each other's changes as they type.</p>
      {error && <p class="error-text">{error}</p>}
      {shares === null && !error && <Spinner />}
      {shares !== null &&
        (others.length === 0 ? (
          <p class="hint">There's nobody else on this DogEar yet. An admin can invite people under People and security.</p>
        ) : (
          others.map((p) => {
            const s = shares.find((x) => x.userId === p.id);
            const inh = inherited.get(p.id);
            return (
              <div class="share-row" key={p.id}>
                <Avatar person={p} large />
                <div class="who">
                  <strong>{p.displayName}</strong>
                  <span>{inh ? `Already has access through ${folderLabel(inh.via)}` : `@${p.username}`}</span>
                </div>
                <select aria-label={`Access for ${p.displayName}`} value={s?.permission ?? 'none'} onChange={(e) => void set(p.id, (e.target as HTMLSelectElement).value)}>
                  <option value="none">No access</option>
                  <option value="read">Can read</option>
                  <option value="write">Can edit</option>
                </select>
              </div>
            );
          })
        ))}
    </Modal>
  );
}

// ---------------------------------------------------------------- moving

function FolderPicker({ disabled, onPick }: { disabled: (f: Folder) => boolean; onPick: (f: Folder) => void }) {
  const root = myRoot.value;
  const rows: Array<{ f: Folder; depth: number }> = [];
  const walk = (f: Folder, depth: number) => {
    rows.push({ f, depth });
    for (const c of childrenOf.value.get(f.id) ?? []) walk(c, depth + 1);
  };
  if (root) walk(root, 0);
  for (const roots of sharedRoots.value.values()) for (const r of roots) if (r.access !== 'read') walk(r, 0);
  return (
    <div class="pick-list">
      {rows.map(({ f, depth }) => (
        <button key={f.id} style={{ '--depth': depth }} disabled={disabled(f) || f.access === 'read'} onClick={() => onPick(f)}>
          {f.path === '' ? <Inbox aria-hidden="true" /> : <FolderIcon aria-hidden="true" />}
          {f.path === '' && f.spaceId === me.value?.id ? 'Unfiled (top level)' : folderLabel(f)}
        </button>
      ))}
    </div>
  );
}

export function MoveDialog() {
  const target = moveDialog.value;
  if (!target) return null;
  const close = () => (moveDialog.value = null);
  if (target.kind === 'note') {
    const note = notes.value.get(target.id);
    if (!note) return null;
    return (
      <Modal title={`Move “${note.title}”`} onClose={close}>
        <p>The file moves to the new folder on disk. Links to it are updated.</p>
        <FolderPicker
          disabled={(f) => f.id === note.folderId}
          onPick={(f) => {
            void moveNote(note.id, f.id);
            toast(`Moved to ${f.path === '' ? 'Unfiled' : folderLabel(f)}.`);
            close();
          }}
        />
      </Modal>
    );
  }
  const folder = folders.value.get(target.id);
  if (!folder) return null;
  return (
    <Modal title={`Move “${folder.name}”`} onClose={close}>
      <p>Pick where this notebook should go.</p>
      <FolderPicker
        disabled={(f) => f.spaceId !== folder.spaceId || f.id === folder.parentId || f.id === folder.id || f.path.startsWith(`${folder.path}/`)}
        onPick={(f) => {
          void moveFolder(folder.id, f.id);
          close();
        }}
      />
    </Modal>
  );
}

// ---------------------------------------------------------------- version history

interface Version {
  id: number;
  createdMs: number;
  takenMs: number;
  authors: number[];
  reason: string;
  title: string;
  size: number;
}

/** Line diff (LCS), good enough for notes. */
function lineDiff(a: string, b: string): Array<{ op: 'same' | 'add' | 'del'; text: string }> {
  const x = a.split('\n');
  const y = b.split('\n');
  if (x.length * y.length > 4_000_000) return [{ op: 'same', text: b }];
  const n = x.length;
  const m = y.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: Array<{ op: 'same' | 'add' | 'del'; text: string }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ op: 'same', text: x[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: 'del', text: x[i++] });
    else out.push({ op: 'add', text: y[j++] });
  }
  while (i < n) out.push({ op: 'del', text: x[i++] });
  while (j < m) out.push({ op: 'add', text: y[j++] });
  return out;
}

const REASONS: Record<string, string> = {
  edit: '',
  external: 'before an edit outside DogEar',
  'before-restore': 'before a restore',
};

export function HistoryDialog() {
  const noteId = historyDialog.value;
  const note = noteId ? notes.value.get(noteId) : undefined;
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [showChanges, setShowChanges] = useState(true);
  useEffect(() => {
    if (!noteId) return;
    setVersions(null);
    setSel(null);
    api<Version[]>('GET', `/api/notes/${noteId}/history`)
      .then((v) => {
        setVersions(v);
        if (v[0]) setSel(v[0].id);
      })
      .catch(() => setVersions([]));
  }, [noteId]);
  useEffect(() => {
    setText(null);
    if (sel === null) return;
    api<{ text: string }>('GET', `/api/history/${sel}`)
      .then((h) => setText(h.text))
      .catch(() => setText(''));
  }, [sel]);
  const current = noteId ? (liveDoc(noteId)?.doc.getText(TEXT).toString() ?? null) : null;
  const diff = useMemo(() => (text !== null && current !== null ? lineDiff(current, text) : null), [text, current]);
  if (!noteId || !note) return null;
  const close = () => (historyDialog.value = null);
  const restore = async () => {
    if (sel === null) return;
    try {
      await api('POST', `/api/history/${sel}/restore`);
      toast('Restored. The version you replaced is kept in the history too.');
      close();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't restore that version", { tone: 'error' });
    }
  };
  return (
    <Modal
      title={`History of “${note.title}”`}
      onClose={close}
      wide
      footer={
        <>
          <label class="switch" style={{ marginRight: 'auto' }}>
            <input type="checkbox" checked={showChanges} onChange={(e) => setShowChanges((e.target as HTMLInputElement).checked)} />
            <span class="track" />
            Show what's different from now
          </label>
          <button class="btn" onClick={close}>
            Close
          </button>
          {note.writable && (
            <button class="btn btn-primary" disabled={sel === null || text === null} onClick={() => void restore()}>
              Restore this version
            </button>
          )}
        </>
      }
    >
      {versions === null ? (
        <Spinner />
      ) : versions.length === 0 ? (
        <p>No earlier versions yet. DogEar keeps one every ten minutes or so while a note is being edited, plus one before anything outside DogEar changes the file.</p>
      ) : (
        <div class="history" style={{ margin: '0 -22px' }}>
          <div class="history-list">
            {versions.map((v) => (
              <button key={v.id} aria-current={sel === v.id ? 'true' : undefined} onClick={() => setSel(v.id)}>
                <strong title={fullTime(v.createdMs)}>{relTime(v.createdMs)}</strong>
                <span>
                  {v.authors.length ? `by ${personName(v.authors[0])}` : 'from outside DogEar'}
                  {REASONS[v.reason] ? `, ${REASONS[v.reason]}` : ''}
                </span>
              </button>
            ))}
          </div>
          <div class="history-preview">
            {text === null ? (
              <Spinner />
            ) : showChanges && diff ? (
              <pre>
                {diff.map((d, i) => (
                  <div key={i} class={d.op === 'add' ? 'diff-add' : d.op === 'del' ? 'diff-del' : undefined}>
                    {d.text || ' '}
                  </div>
                ))}
              </pre>
            ) : (
              <pre>{text}</pre>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

void forceFullSync;
