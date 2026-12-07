import type * as Y from 'yjs';

/**
 * Reading a note: its Markdown rendered as a page, as in the web app's reading mode. Ticking
 * a checkbox changes the note; links, links to notes and tags go to the app. Also shows text
 * that isn't a live note (a note in the trash).
 */

export interface ReaderOptions {
  /** The live note: re-rendered as it changes, and checkboxes tick in it. */
  ytext?: Y.Text;
  /** Or fixed text (a preview). */
  text?: string;
  writable: boolean;
  resolveSrc: (src: string) => string | null;
  onLink: (href: string) => void;
  onWiki: (target: string) => void;
}

export interface Reader {
  destroy: () => void;
}

type MarkdownModule = typeof import('../../web/src/lib/markdown');
let md: MarkdownModule | null = null;
const mdReady = import('../../web/src/lib/markdown').then((m) => (md = m));

export function createReader(mount: HTMLElement, opts: ReaderOptions): Reader {
  const root = document.createElement('article');
  root.className = 'prose';
  root.setAttribute('aria-label', 'Note');
  mount.replaceChildren(root);
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const render = () => {
    if (destroyed || !md) return;
    const text = opts.ytext ? opts.ytext.toString() : (opts.text ?? '');
    const rendered = md.renderMarkdown(text);
    // Keep the reader's place when the note changes under it.
    const y = window.scrollY;
    root.innerHTML = rendered.html;
    if (!text.trim()) {
      const p = document.createElement('p');
      p.className = 'prose-empty';
      p.textContent = 'Nothing written here yet.';
      root.append(p);
    }
    for (const img of root.querySelectorAll('img')) {
      const resolved = opts.resolveSrc(img.getAttribute('src') ?? '');
      if (resolved) img.src = resolved;
      else img.remove();
      img.loading = 'lazy';
    }
    for (const a of root.querySelectorAll('a')) {
      const wiki = a.getAttribute('data-wiki');
      const href = a.getAttribute('href') ?? '';
      a.addEventListener('click', (e) => {
        e.preventDefault();
        if (wiki) opts.onWiki(wiki);
        else if (href) opts.onLink(href);
      });
    }
    for (const box of root.querySelectorAll<HTMLInputElement>('input')) {
      const line = box.getAttribute('data-task-line');
      if (line === null || !opts.ytext) {
        if (line === null) box.remove();
        else box.disabled = true;
        continue;
      }
      box.disabled = !opts.writable;
      box.addEventListener('change', () => toggle(Number(line) + rendered.offsetLines));
    }
    void md.renderMath(root);
    window.scrollTo(0, y);
  };

  const toggle = (n: number) => {
    const ytext = opts.ytext;
    if (!ytext || !opts.writable) return;
    const lines = ytext.toString().split('\n');
    let pos = 0;
    for (let i = 0; i < n && i < lines.length; i++) pos += lines[i].length + 1;
    const m = /^(\s*[-*+]\s+)\[([ xX])\]/.exec(lines[n] ?? '');
    if (!m) return;
    const at = pos + m[1].length + 1;
    ytext.doc?.transact(() => {
      ytext.delete(at, 1);
      ytext.insert(at, m[2] === ' ' ? 'x' : ' ');
    });
  };

  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(render, 150);
  };
  opts.ytext?.observe(later);
  if (md) render();
  else void mdReady.then(render);

  return {
    destroy: () => {
      destroyed = true;
      if (timer) clearTimeout(timer);
      opts.ytext?.unobserve(later);
      root.remove();
    },
  };
}
