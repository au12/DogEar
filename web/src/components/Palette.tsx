import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Search } from 'lucide-preact';
import { api } from '../lib/api';
import { idbAll } from '../lib/idb';
import type { DocRecord } from '../lib/docs';
import { type Note, folderLabel, folders, me, myRoot, notes, online, reachable } from '../lib/state';
import { listView, openNote } from '../lib/router';
import { createNote } from '../lib/sync';
import { relTime } from '../lib/util';
import { palette } from './actions';
import { Modal } from './ui';
import { focusTitleSoon } from './Sidebar';

interface Hit {
  id: string;
  title: string;
  folderId: string;
  snippet?: string;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Server snippets mark matches with \u0001…\u0002; turn those into <mark> safely. */
function snippetHtml(s: string): string {
  const plain = s
    .replace(/(^|\s)[-*+]\s+\[[ xX]\]\s+/g, '$1')
    .replace(/(^|\s)(#{1,6}|>|[-*+]|\d+[.)])\s+/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_m, t, alias) => alias || t)
    .replace(/[*_`~]{1,3}/g, '')
    .replace(/\s+/g, ' ');
  return escapeHtml(plain).replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>');
}

function highlight(text: string, q: string): string {
  if (!q) return escapeHtml(text);
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return escapeHtml(text);
  return `${escapeHtml(text.slice(0, i))}<mark>${escapeHtml(text.slice(i, i + q.length))}</mark>${escapeHtml(text.slice(i + q.length))}`;
}

async function localTextSearch(q: string): Promise<Hit[]> {
  const docs = await idbAll<DocRecord>('docs');
  const needle = q.toLowerCase();
  const out: Hit[] = [];
  for (const d of docs) {
    const n = notes.value.get(d.id);
    if (!n) continue;
    const i = d.text.toLowerCase().indexOf(needle);
    if (i < 0) continue;
    const start = Math.max(0, i - 40);
    const raw = d.text.slice(start, i + needle.length + 60).replace(/\s+/g, ' ');
    const at = raw.toLowerCase().indexOf(needle);
    out.push({ id: n.id, title: n.title, folderId: n.folderId, snippet: `${start ? '…' : ''}${raw.slice(0, at)}\u0001${raw.slice(at, at + needle.length)}\u0002${raw.slice(at + needle.length)}…` });
    if (out.length >= 40) break;
  }
  return out;
}

export function Palette() {
  return palette.value ? <PaletteInner /> : null;
}

function PaletteInner() {
  const p = palette.value!;
  const [q, setQ] = useState(p.query);
  const [textHits, setTextHits] = useState<Hit[]>([]);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const titleHits = useMemo<Note[]>(() => {
    const all = [...notes.value.values()];
    const query = q.trim().toLowerCase();
    if (!query) return all.sort((a, b) => b.updatedMs - a.updatedMs).slice(0, 12);
    return all
      .filter((n) => n.title.toLowerCase().includes(query))
      .sort((a, b) => Number(!a.title.toLowerCase().startsWith(query)) - Number(!b.title.toLowerCase().startsWith(query)) || b.updatedMs - a.updatedMs)
      .slice(0, 12);
  }, [q, notes.value]);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setTextHits([]);
      return;
    }
    let stop = false;
    const t = setTimeout(async () => {
      let hits: Hit[] = [];
      try {
        hits = online.value && reachable.value ? await api<Hit[]>('GET', `/api/search?q=${encodeURIComponent(query)}`) : await localTextSearch(query);
      } catch {
        hits = await localTextSearch(query);
      }
      if (!stop) setTextHits(hits);
    }, 160);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [q]);

  const titleIds = new Set(titleHits.map((n) => n.id));
  const bodyHits = textHits.filter((h) => !titleIds.has(h.id)).slice(0, 30);
  const exact = titleHits.some((n) => n.title.toLowerCase() === q.trim().toLowerCase());
  const canCreate = q.trim().length > 0 && !exact;
  const total = titleHits.length + bodyHits.length + (canCreate ? 1 : 0);
  const close = () => (palette.value = null);

  const choose = async (i: number) => {
    if (i < titleHits.length) {
      openNote(titleHits[i].id);
    } else if (i < titleHits.length + bodyHits.length) {
      openNote(bodyHits[i - titleHits.length].id);
    } else if (canCreate) {
      const lv = listView.value;
      const folder = lv.kind === 'folder' && folders.value.get(lv.id)?.access !== 'read' ? lv.id : myRoot.value?.id;
      if (folder) {
        const id = await createNote(folder, { title: q.trim() });
        openNote(id);
        focusTitleSoon();
      }
    }
    close();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(total - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void choose(active);
    }
  };

  const folderName = (id: string) => {
    const f = folders.value.get(id);
    return f ? (f.path === '' && f.spaceId === me.value?.id ? 'Unfiled' : folderLabel(f)) : '';
  };

  let idx = -1;
  return (
    <Modal title="Search" onClose={close} class="palette" labelledHead={false}>
      <div class="palette-input" style={{ margin: '-8px -22px 0' }}>
        <Search aria-hidden="true" />
        <input
          autoFocus
          value={q}
          placeholder="Search notes, or type a title to create one"
          aria-label="Search notes"
          onInput={(e) => {
            setQ((e.target as HTMLInputElement).value);
            setActive(0);
          }}
          onKeyDown={onKey}
        />
      </div>
      <div class="palette-results" ref={list} style={{ margin: '0 -16px' }} role="listbox">
        {titleHits.length > 0 && <div class="palette-group">{q.trim() ? 'Titles' : 'Recently edited'}</div>}
        {titleHits.map((n) => {
          idx++;
          const i = idx;
          return (
            <button key={n.id} class="palette-item" role="option" aria-selected={active === i} onMouseMove={() => setActive(i)} onClick={() => void choose(i)}>
              <strong dangerouslySetInnerHTML={{ __html: highlight(n.title, q.trim()) }} />
              <span>
                {folderName(n.folderId)}, edited {relTime(n.updatedMs).toLowerCase()}
              </span>
            </button>
          );
        })}
        {bodyHits.length > 0 && <div class="palette-group">In the text{!online.value ? ' (on this device)' : ''}</div>}
        {bodyHits.map((h) => {
          idx++;
          const i = idx;
          return (
            <button key={h.id} class="palette-item" role="option" aria-selected={active === i} onMouseMove={() => setActive(i)} onClick={() => void choose(i)}>
              <strong>{h.title}</strong>
              {h.snippet && <span dangerouslySetInnerHTML={{ __html: snippetHtml(h.snippet) }} />}
            </button>
          );
        })}
        {canCreate &&
          (() => {
            idx++;
            const i = idx;
            return (
              <button class="palette-item" role="option" aria-selected={active === i} onMouseMove={() => setActive(i)} onClick={() => void choose(i)}>
                <strong>Create “{q.trim()}”</strong>
                <span>New note</span>
              </button>
            );
          })()}
        {total === 0 && <div class="palette-group">No notes match.</div>}
      </div>
      <div class="palette-foot" style={{ margin: '0 -22px -6px' }}>
        <span>↑↓ to move</span>
        <span>Enter to open</span>
        <span>Esc to close</span>
      </div>
    </Modal>
  );
}
