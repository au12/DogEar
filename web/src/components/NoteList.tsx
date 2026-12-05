import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ArrowDownWideNarrow, ArrowLeft, ChevronRight, Ellipsis, Folder as FolderIcon, FolderInput, FolderPlus, Menu, Pencil, Plus, Share2, Trash2 } from 'lucide-preact';
import {
  type Note,
  childrenOf,
  deepCounts,
  dogears,
  folderLabel,
  folders,
  me,
  myRoot,
  notes,
  notesByFolder,
  people,
  shareThreads,
  trashDays,
} from '../lib/state';
import { listView, mobilePane, openNote, screen, showList, showPane } from '../lib/router';
import { cls, relTime } from '../lib/util';
import { Avatar, promptDialog, showMenu, confirmDialog } from './ui';
import { DRAG_NOTE, navOpen, newFolderIn, newNoteIn } from './Sidebar';
import { openMoveDialog, openShareDialog } from './actions';
import { renameFolder, trashFolder } from '../lib/sync';
import { TrashList } from './Trash';

type Sort = 'updated' | 'title' | 'created';
const SORT_KEY = 'dogear.sort';

function sortNotes(list: Note[], sort: Sort): Note[] {
  const out = [...list];
  if (sort === 'title') out.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
  else if (sort === 'created') out.sort((a, b) => b.createdMs - a.createdMs);
  else out.sort((a, b) => b.updatedMs - a.updatedMs);
  return out;
}

function NoteRow({ note, showFolder }: { note: Note; showFolder: boolean }) {
  const scr = screen.value;
  const current = scr.kind === 'notes' && scr.noteId === note.id;
  const folder = folders.value.get(note.folderId);
  const editor = note.updatedBy && note.updatedBy !== me.value?.id ? people.value.get(note.updatedBy) : undefined;
  const shared = folder ? shareThreads(folder).length > 0 : false;
  return (
    <button
      class="note-row"
      aria-current={current ? 'true' : undefined}
      draggable={note.writable}
      onDragStart={(e) => {
        e.dataTransfer?.setData(DRAG_NOTE, note.id);
        e.dataTransfer!.effectAllowed = 'move';
      }}
      onClick={() => openNote(note.id)}
    >
      {dogears.value.has(note.id) && <span class="mini-fold" aria-label="Dog-eared" />}
      <span class="t">
        <strong>{note.title}</strong>
        <time dateTime={new Date(note.updatedMs).toISOString()}>{relTime(note.updatedMs)}</time>
      </span>
      <p class="x">{note.excerpt}</p>
      {(showFolder || editor || shared) && (
        <span class="m">
          {editor && <Avatar person={editor} title={`Last edited by ${editor.displayName}`} />}
          {showFolder && folder && (
            <>
              <FolderIcon size={12} aria-hidden="true" />
              {folderLabel(folder)}
            </>
          )}
          {!showFolder && editor && <span>Edited by {editor.displayName}</span>}
        </span>
      )}
    </button>
  );
}

export function NoteList() {
  const lv = listView.value;
  const [sort, setSort] = useState<Sort>((localStorage.getItem(SORT_KEY) as Sort) ?? 'updated');
  const [limit, setLimit] = useState(150);
  const sentinel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const folder = lv.kind === 'folder' ? folders.value.get(lv.id) : undefined;
  useEffect(() => {
    setLimit(150);
    scroller.current?.scrollTo({ top: 0 });
  }, [lv]);

  useEffect(() => {
    // A folder that disappeared (deleted, unshared) falls back to all notes.
    if (lv.kind === 'folder' && !folder && folders.value.size > 0) showList({ kind: 'all' });
  }, [lv, folder]);

  const items = useMemo(() => {
    let list: Note[] = [];
    if (lv.kind === 'all') list = [...notes.value.values()];
    else if (lv.kind === 'folder') list = notesByFolder.value.get(lv.id) ?? [];
    else if (lv.kind === 'tag') list = [...notes.value.values()].filter((n) => n.tags.includes(lv.tag));
    else if (lv.kind === 'dogeared') {
      const order = me.value?.prefs.dogears ?? [];
      return order.map((id) => notes.value.get(id)).filter((n): n is Note => !!n);
    }
    return sortNotes(list, sort);
  }, [lv, notes.value, notesByFolder.value, sort, me.value]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setLimit((l) => l + 150);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [items.length > limit]);

  if (lv.kind === 'trash') return <TrashList />;

  const subfolders = lv.kind === 'folder' ? (childrenOf.value.get(lv.id) ?? []) : [];
  const title =
    lv.kind === 'all' ? 'All notes' : lv.kind === 'dogeared' ? 'Dog-eared' : lv.kind === 'tag' ? `#${lv.tag}` : folder ? (folder.path === '' && folder.spaceId === me.value?.id ? 'Unfiled' : folderLabel(folder)) : '';
  const writable = lv.kind === 'folder' ? folder?.access !== 'read' : true;
  const targetFolder = lv.kind === 'folder' && folder && writable ? folder.id : myRoot.value?.id;
  const threads = folder ? shareThreads(folder) : [];

  const sortMenu = (e: MouseEvent) =>
    showMenu(e, [
      { label: `${sort === 'updated' ? '✓ ' : ''}Last edited`, run: () => pickSort('updated') },
      { label: `${sort === 'created' ? '✓ ' : ''}Date created`, run: () => pickSort('created') },
      { label: `${sort === 'title' ? '✓ ' : ''}Title`, run: () => pickSort('title') },
    ]);
  const pickSort = (s: Sort) => {
    setSort(s);
    localStorage.setItem(SORT_KEY, s);
  };

  const folderMenu = (e: MouseEvent) => {
    if (!folder) return;
    showMenu(e, [
      { label: 'New notebook inside', icon: FolderPlus, run: () => void newFolderIn(folder.id), hidden: !writable },
      { label: 'Rename', icon: Pencil, run: () => void renameFolderPrompt(), hidden: !writable || folder.path === '' },
      { label: 'Share…', icon: Share2, run: () => openShareDialog(folder.id), hidden: folder.access !== 'owner' },
      { label: 'Move to…', icon: FolderInput, run: () => openMoveDialog({ kind: 'folder', id: folder.id }), hidden: !writable || folder.path === '' },
      { label: 'Move to trash', icon: Trash2, danger: true, run: () => void trashFolderPrompt(), hidden: !writable || folder.path === '' },
    ]);
  };
  const renameFolderPrompt = async () => {
    if (!folder) return;
    const name = await promptDialog({ title: 'Rename notebook', confirm: 'Rename', value: folder.name, message: 'The folder on disk is renamed too.' });
    if (name) await renameFolder(folder.id, name);
  };
  const trashFolderPrompt = async () => {
    if (!folder) return;
    const count = deepCounts.value.get(folder.id) ?? 0;
    if (
      await confirmDialog({
        title: `Move “${folder.name}” to the trash?`,
        message: `${count ? `It holds ${count} note${count === 1 ? '' : 's'}. ` : ''}You can restore it from the trash for ${trashDays.value} days.`,
        confirm: 'Move to trash',
        danger: true,
      })
    ) {
      await trashFolder(folder.id);
      showList({ kind: 'all' });
    }
  };

  return (
    <section class="list" aria-label={title}>
      <div class="list-head">
        <button class="icon-btn mobile-only" aria-label="Notebooks" onClick={() => showPane('nav')}>
          <ArrowLeft />
        </button>
        <button class="icon-btn nav-toggle" aria-label="Show notebooks" onClick={() => (navOpen.value = true)}>
          <Menu />
        </button>
        <h1 class="list-title">{title}</h1>
        {lv.kind !== 'dogeared' && (
          <button class="icon-btn" aria-label="Sort" title="Sort" aria-haspopup="menu" onClick={sortMenu}>
            <ArrowDownWideNarrow />
          </button>
        )}
        {folder && (
          <button class="icon-btn" aria-label="Notebook options" aria-haspopup="menu" onClick={folderMenu}>
            <Ellipsis />
          </button>
        )}
        {targetFolder && writable && (
          <button class="icon-btn desktop-only" aria-label="New note" title="New note" onClick={() => void newNoteIn(targetFolder)}>
            <Plus />
          </button>
        )}
      </div>
      {(threads.length > 0 || folder?.access === 'read') && (
        <div class="list-sub">
          {threads.length > 0 && (
            <span class="avatars">
              {threads.map((p) => (
                <Avatar key={p.id} person={p} />
              ))}
            </span>
          )}
          <span>
            {folder?.spaceId === me.value?.id
              ? `Shared with ${threads.map((p) => p.displayName).join(', ')}`
              : `${threads[0]?.displayName ?? 'Someone'} shared this${folder?.access === 'read' ? ' to read' : ''}`}
          </span>
        </div>
      )}
      <div class="list-scroll" ref={scroller}>
        {subfolders.map((f) => (
          <button key={f.id} class="note-row" style={{ paddingTop: '10px', paddingBottom: '10px' }} onClick={() => showList({ kind: 'folder', id: f.id })}>
            <span class="t" style={{ alignItems: 'center' }}>
              <FolderIcon size={16} style={{ color: 'var(--pencil)', flex: 'none' }} aria-hidden="true" />
              <strong>{f.name}</strong>
              <span style={{ color: 'var(--faint)', fontSize: '12px' }}>{deepCounts.value.get(f.id) || ''}</span>
              <ChevronRight size={15} style={{ color: 'var(--faint)' }} aria-hidden="true" />
            </span>
          </button>
        ))}
        {items.slice(0, limit).map((n) => (
          <NoteRow key={n.id} note={n} showFolder={lv.kind !== 'folder'} />
        ))}
        {items.length > limit && <div ref={sentinel} style={{ height: '40px' }} />}
        {items.length === 0 && subfolders.length === 0 && (
          <div class="list-empty">
            {lv.kind === 'dogeared' ? (
              <p>Fold the corner of a note to keep it here. Look for the turned-down corner at the top right of every page.</p>
            ) : lv.kind === 'tag' ? (
              <p>No notes have this tag any more.</p>
            ) : (
              <>
                <p>{lv.kind === 'all' ? 'No notes yet.' : 'Nothing in this notebook yet.'}</p>
                {targetFolder && writable && (
                  <button class="btn" onClick={() => void newNoteIn(targetFolder)}>
                    <Plus size={16} aria-hidden="true" /> New note
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
      {targetFolder && writable && mobilePane.value === 'list' && (
        <button class="fab mobile-only" aria-label="New note" onClick={() => void newNoteIn(targetFolder)}>
          <Plus />
        </button>
      )}
    </section>
  );
}
