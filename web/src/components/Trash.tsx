import { useEffect, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { ArrowLeft, Folder as FolderIcon, FileText, Menu, RotateCcw, Trash2 } from 'lucide-preact';
import { api, ApiError } from '../lib/api';
import { me, online, people, toast, trashDays } from '../lib/state';
import { openNote, showList, showPane } from '../lib/router';
import { pull } from '../lib/sync';
import { fullTime, relTime } from '../lib/util';
import { confirmDialog, Spinner } from './ui';
import { navOpen } from './Sidebar';
import { useMarkdownModule } from './NotePane';

interface TrashItem {
  id: string;
  kind: 'note' | 'folder';
  spaceId: number;
  title: string;
  originalPath: string;
  trashedMs: number;
  trashedBy: number | null;
  origin: 'user' | 'external';
  itemCount: number;
  expiresMs: number;
}

const items = signal<TrashItem[] | null>(null);
const selected = signal<string | null>(null);

async function load() {
  try {
    items.value = await api<TrashItem[]>('GET', '/api/trash');
  } catch (err) {
    if (!(err instanceof ApiError)) items.value = items.value ?? [];
  }
}

function who(t: TrashItem): string {
  if (t.origin === 'external') return 'Deleted outside DogEar';
  if (t.trashedBy === me.value?.id) return 'Deleted by you';
  const p = t.trashedBy ? people.value.get(t.trashedBy) : undefined;
  return p ? `Deleted by ${p.displayName}` : 'Deleted';
}

async function restore(t: TrashItem) {
  try {
    const r = await api<{ kind: string; id: string }>('POST', `/api/trash/${t.id}/restore`);
    items.value = (items.value ?? []).filter((x) => x.id !== t.id);
    selected.value = null;
    await pull();
    if (r.kind === 'note') openNote(r.id);
    else showList({ kind: 'folder', id: r.id });
    toast(`Restored “${t.title}”.`);
  } catch (err) {
    toast(err instanceof ApiError ? err.message : "Couldn't restore it", { tone: 'error' });
  }
}

async function purge(t: TrashItem) {
  const ok = await confirmDialog({
    title: `Delete “${t.title}” for good?`,
    message: t.kind === 'folder' ? `This removes the notebook and the ${t.itemCount} note${t.itemCount === 1 ? '' : 's'} in it from disk. It can't be undone.` : "This removes the file from disk. It can't be undone.",
    confirm: 'Delete forever',
    danger: true,
  });
  if (!ok) return;
  try {
    await api('DELETE', `/api/trash/${t.id}`);
    items.value = (items.value ?? []).filter((x) => x.id !== t.id);
    selected.value = null;
  } catch (err) {
    toast(err instanceof ApiError ? err.message : "Couldn't delete it", { tone: 'error' });
  }
}

export function TrashList() {
  useEffect(() => {
    void load();
  }, []);
  const list = items.value;
  const empty = async () => {
    const mine = (list ?? []).filter((t) => t.spaceId === me.value?.id);
    if (!mine.length) return;
    if (!(await confirmDialog({ title: 'Empty the trash?', message: `${mine.length} item${mine.length === 1 ? '' : 's'} will be deleted from disk for good.`, confirm: 'Empty trash', danger: true }))) return;
    await api('DELETE', '/api/trash');
    await load();
  };
  return (
    <section class="list" aria-label="Trash">
      <div class="list-head">
        <button class="icon-btn mobile-only" aria-label="Notebooks" onClick={() => showPane('nav')}>
          <ArrowLeft />
        </button>
        <button class="icon-btn nav-toggle" aria-label="Show notebooks" onClick={() => (navOpen.value = true)}>
          <Menu />
        </button>
        <h1 class="list-title">Trash</h1>
        {!!list?.length && (
          <button class="btn btn-small btn-quiet" onClick={() => void empty()}>
            Empty
          </button>
        )}
      </div>
      <div class="list-sub">Kept for {trashDays.value} days, then deleted from disk.</div>
      <div class="list-scroll">
        {!online.value && <div class="list-empty"><p>The trash needs a connection.</p></div>}
        {list === null && online.value && (
          <div class="list-empty">
            <Spinner />
          </div>
        )}
        {list?.length === 0 && (
          <div class="list-empty">
            <p>Nothing in the trash.</p>
          </div>
        )}
        {list?.map((t) => (
          <button
            key={t.id}
            class="note-row"
            aria-current={selected.value === t.id ? 'true' : undefined}
            onClick={() => {
              selected.value = t.id;
              showPane('note');
            }}
          >
            <span class="t">
              {t.kind === 'folder' ? <FolderIcon size={15} aria-hidden="true" /> : <FileText size={15} aria-hidden="true" />}
              <strong>{t.title}</strong>
              <time title={fullTime(t.trashedMs)}>{relTime(t.trashedMs)}</time>
            </span>
            <p class="x">
              {who(t)}
              {t.kind === 'folder' ? `, with ${t.itemCount} note${t.itemCount === 1 ? '' : 's'}` : ''}
            </p>
          </button>
        ))}
      </div>
    </section>
  );
}

export function TrashPreview() {
  const t = (items.value ?? []).find((x) => x.id === selected.value);
  const [text, setText] = useState<string | null>(null);
  const md = useMarkdownModule();
  useEffect(() => {
    setText(null);
    if (!t || t.kind !== 'note') return;
    api<{ text: string }>('GET', `/api/trash/${t.id}/text`)
      .then((r) => setText(r.text))
      .catch(() => setText(''));
  }, [t?.id]);
  if (!t)
    return (
      <section class="page">
        <div class="empty-page">
          <div class="stack">
            <Trash2 size={32} aria-hidden="true" />
            <p>Pick something to restore it, or delete it for good.</p>
          </div>
        </div>
      </section>
    );
  return (
    <section class="page" aria-label={t.title}>
      <div class="page-head">
        <button class="icon-btn mobile-only" aria-label="Back" onClick={() => showPane('list')}>
          <ArrowLeft />
        </button>
        <div class="crumbs">
          <span style={{ padding: '4px 6px' }}>Was in {t.originalPath.includes('/') ? t.originalPath.slice(0, t.originalPath.lastIndexOf('/')) : 'Unfiled'}</span>
        </div>
        <button class="btn btn-small" onClick={() => void restore(t)}>
          <RotateCcw size={15} aria-hidden="true" /> Restore
        </button>
        <button class="btn btn-small btn-danger" onClick={() => void purge(t)}>
          Delete forever
        </button>
      </div>
      <div class="page-scroll" style={{ overflowY: 'auto', flex: 1 }}>
        <div class="title-wrap">
          <div class="title-input" style={{ color: 'var(--pencil)' }}>
            {t.title}
          </div>
          <div class="note-meta">
            <span>{who(t)}</span>
            <span>Gone for good {relTime(t.expiresMs).toLowerCase() === 'just now' ? 'soon' : `after ${new Date(t.expiresMs).toLocaleDateString()}`}</span>
          </div>
        </div>
        {t.kind === 'note' ? (
          text === null || !md ? (
            <div class="editor-loading">
              <Spinner />
            </div>
          ) : (
            <article class="prose" dangerouslySetInnerHTML={{ __html: md.renderMarkdown(text).html }} />
          )
        ) : (
          <div class="prose">
            <p>
              A notebook with {t.itemCount} note{t.itemCount === 1 ? '' : 's'}. Restore it to see them again, with their sharing settings.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
