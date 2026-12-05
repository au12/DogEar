import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import {
  Bookmark,
  ChevronRight,
  Folder as FolderIcon,
  FolderInput,
  FolderPlus,
  Hash,
  Inbox,
  Layers,
  LogOut,
  Ellipsis,
  Pencil,
  Plus,
  Search,
  Settings,
  Share2,
  Shield,
  Trash2,
} from 'lucide-preact';
import {
  type Folder,
  childrenOf,
  deepCounts,
  dogears,
  folderLabel,
  folders,
  lastSyncedMs,
  me,
  myRoot,
  notes,
  notesByFolder,
  online,
  pendingChanges,
  people,
  reachable,
  shareThreads,
  sharedRoots,
  syncing,
  tagCounts,
  trashDays,
} from '../lib/state';
import { listView, navigate, screen, showList } from '../lib/router';
import { createFolder, createNote, moveFolder, moveNote, renameFolder, trashFolder } from '../lib/sync';
import { cls, modKey, relTime } from '../lib/util';
import { Avatar, Logo, confirmDialog, promptDialog, showMenu } from './ui';
import { openMoveDialog, openPalette, openShareDialog, signOut } from './actions';
import { openNote } from '../lib/router';

const OPEN_KEY = 'dogear.openFolders';
const openFolders = signal<Set<string>>(new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]') as string[]));
function toggleOpen(id: string, force?: boolean) {
  const next = new Set(openFolders.value);
  const want = force ?? !next.has(id);
  if (want) next.add(id);
  else next.delete(id);
  openFolders.value = next;
  localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
}

export const navOpen = signal(false);

function select(view: Parameters<typeof showList>[0]) {
  showList(view);
  navOpen.value = false;
}

const DRAG_NOTE = 'application/x-dogear-note';
const DRAG_FOLDER = 'application/x-dogear-folder';

function FolderRow({ folder, depth }: { folder: Folder; depth: number }) {
  const kids = childrenOf.value.get(folder.id) ?? [];
  const open = openFolders.value.has(folder.id);
  const lv = listView.value;
  const current = lv.kind === 'folder' && lv.id === folder.id;
  const threads = shareThreads(folder);
  const directShare = folder.spaceId === me.value?.id && threads.length > 0;
  const [drop, setDrop] = useState(false);
  const writable = folder.access !== 'read';

  const menu = (e: MouseEvent) => {
    e.stopPropagation();
    showMenu(e, [
      { label: 'New note here', icon: Plus, run: () => void newNoteIn(folder.id), hidden: !writable },
      { label: 'New notebook inside', icon: FolderPlus, run: () => void newFolderIn(folder.id), hidden: !writable },
      { divider: true, label: '', run: () => {}, hidden: !writable },
      { label: 'Rename', icon: Pencil, run: () => void rename(folder), hidden: !writable || folder.path === '' },
      { label: 'Share…', icon: Share2, run: () => openShareDialog(folder.id), hidden: folder.access !== 'owner' },
      { label: 'Move to…', icon: FolderInput, run: () => openMoveDialog({ kind: 'folder', id: folder.id }), hidden: !writable || folder.path === '' },
      { label: 'Move to trash', icon: Trash2, danger: true, run: () => void remove(folder), hidden: !writable || folder.path === '' },
    ]);
  };

  return (
    <>
      <div
        class={cls('nav-row', drop && 'drop-target')}
        role="treeitem"
        aria-expanded={kids.length ? open : undefined}
        aria-current={current ? 'true' : undefined}
        style={{ '--depth': depth }}
        tabIndex={0}
        draggable={folder.path !== '' && writable}
        onClick={() => select({ kind: 'folder', id: folder.id })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') select({ kind: 'folder', id: folder.id });
          if (e.key === 'ArrowRight' && kids.length) toggleOpen(folder.id, true);
          if (e.key === 'ArrowLeft' && kids.length) toggleOpen(folder.id, false);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          menu(e);
        }}
        onDragStart={(e) => {
          e.dataTransfer?.setData(DRAG_FOLDER, folder.id);
          e.dataTransfer!.effectAllowed = 'move';
        }}
        onDragOver={(e) => {
          const types = e.dataTransfer?.types ?? [];
          if (!writable || (!types.includes(DRAG_NOTE) && !types.includes(DRAG_FOLDER))) return;
          e.preventDefault();
          setDrop(true);
        }}
        onDragLeave={() => setDrop(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrop(false);
          const noteId = e.dataTransfer?.getData(DRAG_NOTE);
          const folderId = e.dataTransfer?.getData(DRAG_FOLDER);
          if (noteId) void moveNote(noteId, folder.id);
          else if (folderId && folderId !== folder.id) void moveFolder(folderId, folder.id);
        }}
      >
        {kids.length ? (
          <span
            class="twisty"
            data-open={open}
            onClick={(e) => {
              e.stopPropagation();
              toggleOpen(folder.id);
            }}
            aria-hidden="true"
          >
            <ChevronRight />
          </span>
        ) : (
          <span class="twisty" aria-hidden="true" />
        )}
        <span class="label">{folderLabel(folder)}</span>
        {threads.length > 0 && (
          <span class="threads" title={directShare ? `Shared with ${threads.map((p) => p.displayName).join(', ')}` : `Shared by ${threads[0].displayName}`}>
            {threads.slice(0, 3).map((p) => (
              <span key={p.id} class="dot" style={{ '--c': p.color }} />
            ))}
          </span>
        )}
        <span class="count">{deepCounts.value.get(folder.id) || ''}</span>
        <button class="icon-btn row-menu" aria-label={`More for ${folderLabel(folder)}`} aria-haspopup="menu" onClick={menu}>
          <Ellipsis />
        </button>
      </div>
      {open && kids.map((k) => <FolderRow key={k.id} folder={k} depth={depth + 1} />)}
    </>
  );
}

async function newNoteIn(folderId: string) {
  const id = await createNote(folderId);
  toggleOpen(folderId, true);
  showList({ kind: 'folder', id: folderId });
  openNote(id);
  navOpen.value = false;
  focusTitleSoon();
}

export function focusTitleSoon() {
  setTimeout(() => {
    const t = document.querySelector<HTMLTextAreaElement>('.title-input');
    t?.focus();
    t?.select();
  }, 60);
}

async function newFolderIn(parentId: string) {
  const name = await promptDialog({ title: 'New notebook', confirm: 'Create', placeholder: 'Name' });
  if (!name) return;
  const id = await createFolder(parentId, name);
  toggleOpen(parentId, true);
  select({ kind: 'folder', id });
}

async function rename(folder: Folder) {
  const name = await promptDialog({ title: 'Rename notebook', confirm: 'Rename', value: folder.name, message: 'The folder on disk is renamed too.' });
  if (name) await renameFolder(folder.id, name);
}

async function remove(folder: Folder) {
  const count = deepCounts.value.get(folder.id) ?? 0;
  const ok = await confirmDialog({
    title: `Move “${folder.name}” to the trash?`,
    message: `${count ? `It holds ${count} note${count === 1 ? '' : 's'}. ` : ''}You can restore it from the trash for ${trashDays.value} days.`,
    confirm: 'Move to trash',
    danger: true,
  });
  if (!ok) return;
  await trashFolder(folder.id);
  const lv = listView.value;
  if (lv.kind === 'folder' && !folders.value.has(lv.id)) showList({ kind: 'all' });
}

function SyncState() {
  const isOnline = online.value && reachable.value;
  const pending = pendingChanges.value;
  const state = !isOnline ? 'offline' : syncing.value || pending ? 'syncing' : 'ok';
  const text = !isOnline
    ? pending
      ? `Offline · ${pending} unsent`
      : 'Offline'
    : pending
      ? `Sending ${pending}…`
      : lastSyncedMs.value
        ? 'Up to date'
        : 'Connecting…';
  return (
    <span class="sync-state" data-state={state} title={lastSyncedMs.value ? `Last synced ${relTime(lastSyncedMs.value)}` : undefined}>
      <span class="pulse" aria-hidden="true" />
      {text.replace(' · ', ', ')}
    </span>
  );
}

export function Sidebar() {
  const user = me.value!;
  const root = myRoot.value;
  const lv = listView.value;
  const topFolders = root ? (childrenOf.value.get(root.id) ?? []) : [];
  const unfiled = root ? (notesByFolder.value.get(root.id)?.length ?? 0) : 0;
  const shared = sharedRoots.value;
  const tags = tagCounts.value;
  const dogearCount = [...dogears.value].filter((id) => notes.value.has(id)).length;
  const [allTags, setAllTags] = useState(false);
  const scr = screen.value;

  const userMenu = (e: MouseEvent) =>
    showMenu(e, [
      { label: 'Settings', icon: Settings, run: () => navigate({ kind: 'settings', section: 'account' }) },
      { label: 'People and security', icon: Shield, run: () => navigate({ kind: 'admin', section: 'people' }), hidden: user.role !== 'admin' },
      { divider: true, label: '', run: () => {} },
      { label: 'Sign out', icon: LogOut, run: () => void signOut() },
    ]);

  return (
    <nav class="nav" aria-label="Notebooks">
      <div class="nav-head">
        <a
          class="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            select({ kind: 'all' });
          }}
        >
          <Logo />
          DogEar
        </a>
        <button class="icon-btn" title={`New note (${modKey()}+Alt+N)`} aria-label="New note" onClick={() => root && void newNoteIn(lv.kind === 'folder' && folders.value.get(lv.id)?.access !== 'read' ? lv.id : root.id)}>
          <Plus />
        </button>
      </div>
      <div class="nav-actions">
        <button class="search-trigger" onClick={() => openPalette()}>
          <Search aria-hidden="true" />
          Search
          <kbd>{modKey()} K</kbd>
        </button>
      </div>
      <div class="nav-scroll" role="tree">
        <button class="nav-row" aria-current={lv.kind === 'all' && scr.kind === 'notes' ? 'true' : undefined} onClick={() => select({ kind: 'all' })}>
          <Layers class="glyph" aria-hidden="true" />
          <span class="label">All notes</span>
          <span class="count">{notes.value.size || ''}</span>
        </button>
        <button class="nav-row" aria-current={lv.kind === 'dogeared' && scr.kind === 'notes' ? 'true' : undefined} onClick={() => select({ kind: 'dogeared' })}>
          <Bookmark class="glyph" aria-hidden="true" />
          <span class="label">Dog-eared</span>
          <span class="count">{dogearCount || ''}</span>
        </button>
        {root && unfiled > 0 && (
          <button class="nav-row" aria-current={lv.kind === 'folder' && lv.id === root.id ? 'true' : undefined} onClick={() => select({ kind: 'folder', id: root.id })}>
            <Inbox class="glyph" aria-hidden="true" />
            <span class="label">Unfiled</span>
            <span class="count">{unfiled}</span>
          </button>
        )}

        <div class="nav-section">
          <div class="nav-section-head">
            <span>Notebooks</span>
            {root && (
              <button class="icon-btn" aria-label="New notebook" title="New notebook" onClick={() => void newFolderIn(root.id)}>
                <FolderPlus />
              </button>
            )}
          </div>
          {topFolders.map((f) => (
            <FolderRow key={f.id} folder={f} depth={0} />
          ))}
          {root && topFolders.length === 0 && (
            <button class="nav-row" onClick={() => void newFolderIn(root.id)}>
              <FolderIcon class="glyph" aria-hidden="true" />
              <span class="label" style={{ color: 'var(--pencil)' }}>
                Make your first notebook
              </span>
            </button>
          )}
        </div>

        {shared.size > 0 && (
          <div class="nav-section">
            <div class="nav-section-head">
              <span>Shared with you</span>
            </div>
            {[...shared.entries()].map(([ownerId, roots]) => {
              const owner = people.value.get(ownerId);
              return (
                <div key={ownerId}>
                  {owner && (
                    <div class="nav-person">
                      <Avatar person={owner} />
                      {owner.displayName}
                    </div>
                  )}
                  {roots.map((f) => (
                    <FolderRow key={f.id} folder={f} depth={0} />
                  ))}
                </div>
              );
            })}
          </div>
        )}

        {tags.length > 0 && (
          <div class="nav-section">
            <div class="nav-section-head">
              <span>Tags</span>
            </div>
            {(allTags ? tags : tags.slice(0, 8)).map(([tag, count]) => (
              <button key={tag} class="nav-row" aria-current={lv.kind === 'tag' && lv.tag === tag ? 'true' : undefined} onClick={() => select({ kind: 'tag', tag })}>
                <Hash class="glyph" aria-hidden="true" />
                <span class="label">{tag}</span>
                <span class="count">{count}</span>
              </button>
            ))}
            {tags.length > 8 && (
              <button class="nav-row" onClick={() => setAllTags(!allTags)}>
                <span class="glyph" />
                <span class="label" style={{ color: 'var(--pencil)' }}>
                  {allTags ? 'Fewer tags' : `All ${tags.length} tags`}
                </span>
              </button>
            )}
          </div>
        )}

        <div class="nav-section">
          <button class="nav-row" aria-current={lv.kind === 'trash' && scr.kind === 'notes' ? 'true' : undefined} onClick={() => select({ kind: 'trash' })}>
            <Trash2 class="glyph" aria-hidden="true" />
            <span class="label">Trash</span>
          </button>
        </div>
      </div>
      <div class="nav-foot">
        <button class="me-btn" onClick={userMenu} aria-haspopup="menu" aria-label="Account menu">
          <Avatar person={user} />
          <span class="who">
            <strong>{user.displayName}</strong>
            <SyncState />
          </span>
        </button>
        <button class="icon-btn" aria-label="Settings" title="Settings" onClick={() => navigate({ kind: 'settings', section: 'account' })}>
          <Settings />
        </button>
      </div>
    </nav>
  );
}

export { DRAG_NOTE, newNoteIn, newFolderIn };
