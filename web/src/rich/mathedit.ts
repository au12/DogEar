import type { MathfieldElement } from 'mathlive';
import type { EditorView } from 'prosemirror-view';

/**
 * Writing a formula the way the rest of a note is written: you see it typeset as you type,
 * and nobody needs to know LaTeX. The formula in the note turns into a live math field (MathLive)
 * right where it is: "x^2" puts the 2 up, "/" makes a fraction, "sqrt" a root, "pi" a π, arrow
 * keys move through it and out of it again. Next to it, buttons for the shapes formulas are
 * made of and for symbols; on a touch screen, a keyboard made for formulas. The LaTeX is a
 * button away, for those who'd rather type it (and for formulas the visual editor can't show,
 * which open as LaTeX so nothing in them is lost).
 */

type ML = typeof import('./mathlive');

let ml: ML | null = null;
let loading: Promise<ML> | null = null;

/** MathLive, loaded the first time it's needed. */
export function loadMathLive(): Promise<ML> {
  if (ml) return Promise.resolve(ml);
  loading ??= import('./mathlive').then(
    (m) => {
      m.setUpKeyboard();
      ml = m;
      return m;
    },
    (e: unknown) => {
      loading = null;
      throw e;
    },
  );
  return loading;
}

let preloading = false;

/** Loads MathLive while nothing else is going on, so tapping a formula opens it at once. */
export function preloadMathLive(): void {
  if (ml || preloading || typeof window === 'undefined') return;
  preloading = true;
  const go = () => void loadMathLive().catch(() => (preloading = false));
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(go, { timeout: 5000 });
  else setTimeout(go, 1200);
}

const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/** Where the caret goes in a formula that's opened. */
export type Entry = { side: 'start' | 'end' } | { x: number; y: number };

/** What the formula editor needs from the note's editor. */
export interface MathEditHost {
  view: EditorView;
  /** The formula's element in the note: the math field goes in it, in place of the typeset formula. */
  dom: HTMLElement;
  /** The typeset formula. */
  preview: HTMLElement;
  /** A formula on a line of its own (or $$ in a line): typeset larger. */
  display: boolean;
  block: boolean;
  tex: () => string;
  /** Writes the formula into the note (as it's being typed). */
  commit: (tex: string) => void;
  /** Done with the formula: the caret goes before or after it, and with `focus` the note gets the keyboard back. */
  leave: (side: 'before' | 'after', focus: boolean) => void;
  /** Takes the formula out of the note. */
  remove: () => void;
  /** Typesets the formula in place (for LaTeX editing, and when done). */
  render: (tex: string) => void;
  typeset: (el: HTMLElement, tex: string, display: boolean) => void;
}

// ---------------------------------------------------------------- what the buttons put in

interface Shape {
  /** Shown on the button (KaTeX). */
  icon: string;
  /** Put in the math field: #0 is what's selected, #? an empty box, #@ the thing before the caret. */
  insert: string;
  /** Put in the LaTeX, with the caret at "‸". */
  tex: string;
  title: string;
}

const B = '\\square';

const SHAPES: Shape[] = [
  { icon: `\\dfrac{${B}}{${B}}`, insert: '\\frac{#0}{#?}', tex: '\\frac{‸}{}', title: 'Fraction (type /)' },
  { icon: `${B}^{2}`, insert: '#@^{2}', tex: '^{2}‸', title: 'Squared' },
  { icon: `${B}^{${B}}`, insert: '#@^{#?}', tex: '^{‸}', title: 'Power (type ^)' },
  { icon: `${B}_{${B}}`, insert: '#@_{#?}', tex: '_{‸}', title: 'Subscript (type _)' },
  { icon: `\\sqrt{${B}}`, insert: '\\sqrt{#0}', tex: '\\sqrt{‸}', title: 'Square root (type sqrt)' },
  { icon: `\\sqrt[${B}]{${B}}`, insert: '\\sqrt[#?]{#0}', tex: '\\sqrt[‸]{}', title: 'Root' },
  { icon: `\\left(${B}\\right)`, insert: '\\left(#0\\right)', tex: '\\left(‸\\right)', title: 'Parentheses' },
  { icon: `\\left|${B}\\right|`, insert: '\\left|#0\\right|', tex: '\\left|‸\\right|', title: 'Absolute value' },
  { icon: `\\sum_{${B}}^{${B}}`, insert: '\\sum_{#?}^{#?}', tex: '\\sum_{‸}^{}', title: 'Sum (type sum)' },
  { icon: `\\int_{${B}}^{${B}}`, insert: '\\int_{#?}^{#?}#0\\,\\mathrm{d}x', tex: '\\int_{‸}^{} \\,\\mathrm{d}x', title: 'Integral (type int)' },
  { icon: `\\lim_{${B}\\to${B}}`, insert: '\\lim_{#?\\to#?}', tex: '\\lim_{‸ \\to }', title: 'Limit (type lim)' },
  { icon: `\\left(\\begin{smallmatrix}${B}&${B}\\\\${B}&${B}\\end{smallmatrix}\\right)`, insert: '\\begin{pmatrix}#0 & #?\\\\ #? & #?\\end{pmatrix}', tex: '\\begin{pmatrix} ‸ & \\\\  & \\end{pmatrix}', title: 'Matrix' },
  { icon: '\\text{abc}', insert: '\\text{#0}', tex: '\\text{‸}', title: 'Words, such as units or labels' },
];

/** [label (LaTeX), what it puts in, its name] */
type Sym = [string, string, string];

const fn = (name: string): Sym => [`\\${name}`, `\\${name}`, name];
const same = (latex: string, name: string): Sym => [latex, latex, name];

const SYMBOLS: Array<{ name: string; items: Sym[] }> = [
  {
    name: 'Basic',
    items: [
      same('+', 'plus'), same('-', 'minus'), same('\\times', 'times'), same('\\div', 'divided by'), same('\\cdot', 'dot'), same('\\pm', 'plus or minus'),
      same('=', 'equals'), same('\\ne', 'not equal'), same('\\approx', 'about equal'), same('\\equiv', 'identical'), same('<', 'less than'), same('>', 'greater than'),
      same('\\le', 'at most'), same('\\ge', 'at least'), same('\\propto', 'proportional to'), same('\\infty', 'infinity'), same('\\%', 'percent'),
      same('\\degree', 'degrees'), ["x'", "#@'", 'prime'], same('\\ldots', 'dots'), same('\\therefore', 'therefore'),
    ],
  },
  {
    name: 'Greek',
    items: [
      ...['alpha', 'beta', 'gamma', 'delta', 'varepsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'varphi', 'chi', 'psi', 'omega'].map(
        (n) => same(`\\${n}`, n.replace('var', '')),
      ),
      ...['Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Phi', 'Psi', 'Omega'].map((n) => same(`\\${n}`, `capital ${n.toLowerCase()}`)),
    ],
  },
  {
    name: 'Calculus',
    items: [
      fn('sin'), fn('cos'), fn('tan'), fn('log'), fn('ln'), fn('exp'), fn('max'), fn('min'),
      same('\\partial', 'partial'), same('\\nabla', 'nabla'), same('\\int', 'integral'), same('\\iint', 'double integral'), same('\\oint', 'contour integral'),
      same('\\sum', 'sum'), same('\\prod', 'product'), ['\\mathrm{d}x', '\\differentialD', 'differential'],
      ['\\vec{x}', '\\vec{#0}', 'vector'], ['\\overline{x}', '\\overline{#0}', 'bar'], ['\\hat{x}', '\\hat{#0}', 'hat'], ['\\dot{x}', '\\dot{#0}', 'dot (rate)'],
      ['n!', '#@!', 'factorial'], ['\\binom{n}{k}', '\\binom{#?}{#?}', 'binomial'],
    ],
  },
  {
    name: 'Sets & logic',
    items: [
      same('\\in', 'in'), same('\\notin', 'not in'), same('\\subset', 'subset'), same('\\subseteq', 'subset or equal'), same('\\cup', 'union'), same('\\cap', 'intersection'),
      same('\\emptyset', 'empty set'), same('\\forall', 'for all'), same('\\exists', 'exists'), same('\\neg', 'not'), same('\\land', 'and'), same('\\lor', 'or'),
      same('\\mathbb{N}', 'natural numbers'), same('\\mathbb{Z}', 'integers'), same('\\mathbb{Q}', 'rational numbers'), same('\\mathbb{R}', 'real numbers'),
      same('\\mathbb{C}', 'complex numbers'), same('\\perp', 'perpendicular'), same('\\parallel', 'parallel'), same('\\angle', 'angle'), same('\\sim', 'similar'), same('\\cong', 'congruent'),
    ],
  },
  {
    name: 'Arrows',
    items: [
      same('\\to', 'to'), same('\\leftarrow', 'left arrow'), same('\\leftrightarrow', 'both ways'), same('\\Rightarrow', 'implies'), same('\\Leftarrow', 'implied by'),
      same('\\Leftrightarrow', 'if and only if'), same('\\uparrow', 'up'), same('\\downarrow', 'down'), same('\\mapsto', 'maps to'), same('\\longrightarrow', 'long arrow'),
      same('\\rightleftharpoons', 'equilibrium'),
    ],
  },
];

/** A template as plain LaTeX, and where the caret goes in it (the first empty slot). */
function texOf(insert: string): { text: string; caret: number } {
  const text = insert.replace(/#@|#0|#\?/g, '');
  const slot = insert.search(/#0|#\?/);
  return { text, caret: slot < 0 ? text.length : insert.slice(0, slot).replace(/#@|#0|#\?/g, '').length };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const ICON_TRASH =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

/** Buttons that act without taking the keyboard away from the formula. */
function keepFocus(b: HTMLElement): void {
  b.addEventListener('pointerdown', (e) => e.preventDefault());
  b.addEventListener('mousedown', (e) => e.preventDefault());
}

// ---------------------------------------------------------------- editing one formula

let openEdit: MathEdit | null = null;

/** The formula being edited, if any (one at a time). */
export function currentMathEdit(): MathEdit | null {
  return openEdit;
}

const watchers = new Set<(editing: boolean) => void>();

/** Hears when a formula starts or stops being edited (the apps: Back closes the formula keyboard). */
export function onMathEditing(fn: (editing: boolean) => void): () => void {
  watchers.add(fn);
  return () => watchers.delete(fn);
}

function tell(editing: boolean): void {
  for (const w of watchers) w(editing);
}

export class MathEdit {
  private mf: MathfieldElement | null = null;
  private bar: HTMLElement | null = null;
  private source: HTMLTextAreaElement | null = null;
  private texButton: HTMLButtonElement | null = null;
  private note: HTMLElement | null = null;
  private closed = false;
  private texMode = false;
  private lastTex: string;
  /** The formula as MathLive writes it, just after it was put in the field: while it's still
   * that, nothing was changed, and the note keeps the LaTeX as it was written. */
  private loadedAs: string | null = null;
  private readonly touch = coarse();
  private readonly cleanups: Array<() => void> = [];
  private resize: ResizeObserver | null = null;

  constructor(
    readonly host: MathEditHost,
    private entry: Entry,
  ) {
    openEdit?.close();
    openEdit = this;
    tell(true);
    this.lastTex = host.tex();
    host.dom.classList.add('math-editing');
    if (ml) this.start(ml);
    else {
      host.dom.classList.add('math-loading');
      loadMathLive().then(
        (m) => {
          if (this.closed) return;
          host.dom.classList.remove('math-loading');
          this.start(m);
        },
        () => {
          // Without MathLive (offline before it was ever loaded): the formula as LaTeX.
          if (this.closed) return;
          host.dom.classList.remove('math-loading');
          this.start(null);
        },
      );
    }
  }

  /** Whether an event or an element belongs to the formula editor. */
  contains(target: EventTarget | null): boolean {
    const n = target as Node | null;
    if (!n) return false;
    return (!!this.mf && (n === this.mf || this.mf.contains(n))) || (!!this.bar && this.bar.contains(n));
  }

  get editing(): boolean {
    return !this.closed;
  }

  private start(m: ML | null): void {
    this.buildBar(m);
    const tex = this.host.tex();
    if (m && this.showVisual(m, tex)) {
      this.focusField();
    } else {
      this.showSource(m ? 'The visual editor can’t show all of this formula, so it’s here as LaTeX.' : null);
    }
    this.place();
    // Keep the buttons by the formula as it grows; keep both in view.
    if (typeof ResizeObserver === 'function') {
      this.resize = new ResizeObserver(() => this.place());
      this.resize.observe(this.host.dom);
    }
    const onResize = () => this.place();
    window.addEventListener('resize', onResize);
    this.cleanups.push(() => window.removeEventListener('resize', onResize));
    if (this.touch) this.watchKeyboard();
    else if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => this.bar?.scrollIntoView?.({ block: 'nearest' }));
  }

  // ---------------------------------------------------------------- the math field

  /** Shows the formula as a live math field; false if MathLive can't show all of it. */
  private showVisual(m: ML, tex: string): boolean {
    let mf = this.mf;
    if (!mf) {
      mf = new m.MathfieldElement();
      mf.className = 'math-field';
      mf.setAttribute('aria-label', 'Formula');
      mf.defaultMode = this.host.display ? 'math' : 'inline-math';
      mf.smartFence = true;
      mf.smartSuperscript = true;
      mf.mathVirtualKeyboardPolicy = 'auto';
      mf.popoverPolicy = 'auto';
      mf.environmentPopoverPolicy = 'auto';
      mf.placeholder = this.host.display ? '\\text{Type a formula}' : '\\scriptstyle\\text{formula}';
      this.listen(mf);
      this.mf = mf;
    }
    if (!mf.isConnected) this.host.dom.appendChild(mf);
    mf.value = tex;
    if (tex.trim() && !m.understands(mf)) {
      mf.hidden = true;
      return false;
    }
    mf.hidden = false;
    this.loadedAs = m.exportTex(mf);
    this.texMode = false;
    this.host.preview.hidden = true;
    this.host.dom.classList.remove('math-tex');
    this.syncBar();
    return true;
  }

  private listen(mf: MathfieldElement): void {
    mf.addEventListener('input', () => this.fieldChanged());
    mf.addEventListener('move-out', (e) => {
      e.preventDefault();
      const d = (e as CustomEvent<{ direction: string }>).detail?.direction;
      this.done(d === 'backward' || d === 'upward' ? 'before' : 'after');
    });
    // Enter and Escape finish the formula (before MathLive sees them; while a \command is
    // being typed they're MathLive's, to pick or drop it).
    mf.addEventListener(
      'keydown',
      (e) => {
        if (e.isComposing || this.closed || this.menuOpen()) return;
        const typingCommand = mf.mode === 'latex';
        const mod = e.metaKey || e.ctrlKey;
        if ((e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey && !typingCommand) || (e.key === 'Escape' && !typingCommand) || (mod && e.shiftKey && e.key.toLowerCase() === 'm')) {
          e.preventDefault();
          e.stopPropagation();
          this.done('after');
        }
      },
      { capture: true },
    );
    // The return key of the formula keyboard.
    mf.addEventListener('change', () => {
      if (!this.closed && !this.texMode && mf.hasFocus()) this.done('after');
    });
    mf.addEventListener('focusout', () => this.maybeLeft());
  }

  /** MathLive's own menu (right-click, or a long press) is open: keys are the menu's. */
  private menuOpen(): boolean {
    return !!this.mf?.shadowRoot?.querySelector('[role=presentation]');
  }

  private focusField(): void {
    const mf = this.mf;
    if (!mf) return;
    // The keyboard goes to the formula now (MathLive's own focus() takes a moment, and keys
    // typed meanwhile would go to the note, replacing the formula).
    const sink = mf.shadowRoot?.querySelector<HTMLElement>('[part=keyboard-sink]');
    sink?.focus({ preventScroll: true });
    mf.focus();
    const entry = this.entry;
    try {
      if ('x' in entry) {
        const at = mf.getOffsetFromPoint(entry.x, entry.y, { bias: 0 });
        if (at >= 0) mf.position = at;
      } else mf.position = entry.side === 'start' ? 0 : mf.lastOffset;
    } catch {
      /* where it is */
    }
  }

  private fieldChanged(): void {
    const tex = this.pending();
    if (tex === null) return;
    this.lastTex = tex;
    this.loadedAs = tex;
    this.host.commit(tex);
  }

  /** What's in the field now, if it was changed (MathLive tells about changes a moment after they're made). */
  private pending(): string | null {
    if (this.closed || this.texMode || !this.mf || !ml) return null;
    const tex = ml.exportTex(this.mf);
    return tex === this.lastTex || tex === this.loadedAs ? null : tex;
  }

  // ---------------------------------------------------------------- the LaTeX

  private showSource(note: string | null): void {
    this.fieldChanged();
    this.texMode = true;
    this.syncBar();
    if (this.note) {
      this.note.textContent = note ?? '';
      this.note.hidden = !note;
    }
    // The LaTeX box takes the keyboard first, so the math field lets go of it properly (and
    // takes it back when it's shown again).
    const src = this.source;
    if (src) {
      src.value = this.host.tex();
      src.focus({ preventScroll: true });
      src.setSelectionRange(src.value.length, src.value.length);
    }
    if (this.mf) this.mf.hidden = true;
    this.host.preview.hidden = false;
    this.host.dom.classList.add('math-tex');
    this.host.render(this.host.tex());
  }

  private sourceChanged(): void {
    const src = this.source;
    if (!src || this.closed) return;
    const tex = src.value;
    if (tex === this.lastTex) return;
    this.lastTex = tex;
    this.host.commit(tex);
    this.host.render(tex);
    this.place();
  }

  private toggleSource(): void {
    if (!this.texMode) {
      this.showSource(null);
      return;
    }
    if (!ml) return;
    this.source?.blur();
    if (this.showVisual(ml, this.host.tex())) {
      this.focusField();
    } else if (this.note) {
      this.note.textContent = 'The visual editor can’t show all of this formula. Keep editing it as LaTeX, or remove what it can’t show.';
      this.note.hidden = false;
    }
    this.place();
  }

  /** A button's shape or symbol, into the formula. */
  private put(insert: string, tex?: string): void {
    if (this.closed) return;
    if (!this.texMode && this.mf) {
      this.mf.insert(insert, { format: 'latex', selectionMode: 'placeholder', focus: true, scrollIntoView: true });
      this.fieldChanged();
      return;
    }
    const src = this.source;
    if (!src) return;
    const snippet = tex !== undefined ? { text: tex.replace('‸', ''), caret: Math.max(0, tex.indexOf('‸')) } : texOf(insert);
    let text = snippet.text;
    let at = snippet.caret;
    // A command on its own ends with a space, so a letter typed after it doesn't run into it.
    if (/^\\[a-zA-Z]+$/.test(text)) {
      text += ' ';
      at = text.length;
    }
    const start = src.selectionStart;
    src.setRangeText(text, start, src.selectionEnd, 'end');
    const caret = start + at;
    src.setSelectionRange(caret, caret);
    src.focus();
    this.sourceChanged();
  }

  // ---------------------------------------------------------------- the buttons

  private buildBar(m: ML | null): void {
    const bar = el('div', `math-bar${this.touch ? ' math-bar-touch' : ''}`);
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Formula');
    // Clicks on the bar keep the keyboard where it is (except in the LaTeX box).
    bar.addEventListener('mousedown', (e) => {
      if (e.target !== this.source) e.preventDefault();
    });

    if (!this.touch) {
      const shapes = el('div', 'math-shapes');
      shapes.setAttribute('role', 'toolbar');
      shapes.setAttribute('aria-label', 'Shapes');
      for (const s of SHAPES) {
        const b = el('button', 'math-key math-shape');
        b.type = 'button';
        b.title = s.title;
        b.setAttribute('aria-label', s.title.replace(/ \(.*\)$/, ''));
        keepFocus(b);
        const icon = el('span', 'math-icon');
        b.appendChild(icon);
        this.host.typeset(icon, s.icon, false);
        b.addEventListener('click', () => this.put(s.insert, s.tex));
        shapes.appendChild(b);
      }
      bar.appendChild(shapes);

      const tabs = el('div', 'math-tabs');
      tabs.setAttribute('role', 'tablist');
      const syms = el('div', 'math-symbols');
      syms.setAttribute('role', 'toolbar');
      const show = (i: number) => {
        syms.replaceChildren();
        syms.setAttribute('aria-label', SYMBOLS[i].name);
        tabs.querySelectorAll('button').forEach((t, j) => {
          t.setAttribute('aria-selected', String(i === j));
          t.classList.toggle('on', i === j);
        });
        for (const [label, latex, name] of SYMBOLS[i].items) {
          const b = el('button', 'math-key math-sym');
          b.type = 'button';
          b.title = `${name[0].toUpperCase()}${name.slice(1)}   ${latex.replace(/#[@0?]/g, '')}`;
          b.setAttribute('aria-label', name);
          keepFocus(b);
          const icon = el('span', 'math-icon');
          b.appendChild(icon);
          this.host.typeset(icon, label, false);
          b.addEventListener('click', () => this.put(latex));
          syms.appendChild(b);
        }
      };
      SYMBOLS.forEach((g, i) => {
        const t = el('button', 'math-tab', g.name);
        t.type = 'button';
        t.setAttribute('role', 'tab');
        keepFocus(t);
        t.addEventListener('click', () => show(i));
        tabs.appendChild(t);
      });
      bar.append(tabs, syms);
      show(0);
    }

    const box = el('div', 'math-source-box');
    const src = el('textarea', 'math-source');
    src.rows = this.host.block ? 3 : 2;
    src.spellcheck = false;
    src.autocapitalize = 'off';
    src.setAttribute('autocorrect', 'off');
    src.setAttribute('aria-label', 'Formula in LaTeX');
    src.placeholder = 'LaTeX, for example \\frac{47}{C_f \\sqrt{Mp}}';
    src.addEventListener('input', () => this.sourceChanged());
    src.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape' || (e.key === 'Enter' && (mod || (!this.host.block && !e.shiftKey))) || (mod && e.shiftKey && e.key.toLowerCase() === 'm')) {
        e.preventDefault();
        this.done('after');
      }
    });
    src.addEventListener('focusout', () => this.maybeLeft());
    const note = el('p', 'math-note');
    note.hidden = true;
    box.append(src, note);
    this.source = src;
    this.note = note;
    bar.appendChild(box);

    const foot = el('div', 'math-foot');
    if (!this.touch) {
      const hint = el('span', 'math-hint');
      hint.title = 'Type the formula: these turn into what they stand for as you type';
      for (const [k, what] of [
        ['^', 'power'],
        ['_', 'subscript'],
        ['/', 'fraction'],
        ['sqrt', 'root'],
        ['pi', 'π'],
      ]) {
        const item = el('span', 'math-hint-item');
        item.append(el('kbd', undefined, k), ` ${what}`);
        hint.appendChild(item);
      }
      foot.appendChild(hint);
    }
    const texBtn = el('button', 'math-btn math-tex-btn', 'LaTeX');
    texBtn.type = 'button';
    texBtn.title = 'Edit the formula as LaTeX';
    keepFocus(texBtn);
    texBtn.disabled = !m;
    texBtn.addEventListener('click', () => this.toggleSource());
    this.texButton = texBtn;
    const del = el('button', 'math-btn math-delete');
    del.type = 'button';
    del.title = 'Delete the formula';
    del.setAttribute('aria-label', 'Delete the formula');
    del.innerHTML = ICON_TRASH;
    keepFocus(del);
    del.addEventListener('click', () => this.remove());
    const ok = el('button', 'math-btn math-done');
    ok.type = 'button';
    ok.innerHTML = `${ICON_CHECK}<span>Done</span>`;
    ok.title = 'Done (Enter)';
    keepFocus(ok);
    ok.addEventListener('click', () => this.done('after'));
    // On a touch screen: LaTeX on the left, done on the right (the formula keyboard has undo).
    if (this.touch) foot.append(texBtn, el('span', 'math-grow'), del, ok);
    else foot.append(texBtn, del, ok);
    bar.appendChild(foot);

    if (this.touch) document.body.appendChild(bar);
    else (this.host.view.dom.parentElement ?? this.host.view.dom).appendChild(bar);
    this.bar = bar;
    this.syncBar();
  }

  private syncBar(): void {
    if (!this.bar) return;
    this.bar.classList.toggle('math-bar-tex', this.texMode);
    const box = this.bar.querySelector<HTMLElement>('.math-source-box');
    if (box) box.hidden = !this.texMode;
    if (this.texButton) {
      this.texButton.setAttribute('aria-pressed', String(this.texMode));
      this.texButton.classList.toggle('on', this.texMode);
    }
  }

  /** Puts the buttons by the formula: under it, or over it if there's no room below. */
  place(): void {
    const bar = this.bar;
    if (!bar || this.closed || this.touch) return;
    const parent = bar.offsetParent as HTMLElement | null;
    if (!parent) return;
    const r = this.host.dom.getBoundingClientRect();
    const pr = parent.getBoundingClientRect();
    const w = bar.offsetWidth;
    const h = bar.offsetHeight;
    const left = Math.max(0, Math.min(r.left - pr.left, parent.clientWidth - w));
    const viewBottom = window.visualViewport ? window.visualViewport.height + window.visualViewport.offsetTop : window.innerHeight;
    const roomBelow = viewBottom - r.bottom;
    const above = roomBelow < h + 16 && r.top - h - 16 > 0;
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(above ? r.top - pr.top - h - 8 : r.bottom - pr.top + 8)}px`;
    bar.classList.toggle('above', above);
  }

  /** On a touch screen the buttons sit on the formula keyboard; the formula stays in view above both. */
  private watchKeyboard(): void {
    const kb = window.mathVirtualKeyboard;
    const root = document.documentElement;
    const update = () => {
      const h = kb && kb.visible ? Math.round(kb.boundingRect.height) : 0;
      root.style.setProperty('--math-kb', `${h}px`);
      root.classList.toggle('math-kb-open', h > 0);
      const target = this.texMode ? this.host.dom : (this.mf ?? this.host.dom);
      const room = h + (this.bar?.offsetHeight ?? 0) + 24;
      target.style.scrollMarginBottom = `${room}px`;
      setTimeout(() => target.scrollIntoView?.({ block: 'nearest' }), 30);
    };
    kb?.addEventListener('geometrychange', update);
    kb?.addEventListener('virtual-keyboard-toggle', update);
    this.cleanups.push(() => {
      kb?.removeEventListener('geometrychange', update);
      kb?.removeEventListener('virtual-keyboard-toggle', update);
      root.style.removeProperty('--math-kb');
      root.classList.remove('math-kb-open');
    });
    update();
  }

  // ---------------------------------------------------------------- leaving

  /** Focus went somewhere else on the page (not the note, not the formula's buttons): done. */
  private maybeLeft(): void {
    setTimeout(() => {
      if (this.closed || !document.hasFocus()) return;
      const a = document.activeElement;
      if (this.contains(a) || this.menuOpen()) return;
      // MathLive's own menus and popups are part of the formula.
      if (a instanceof Element && a.closest('.ui-menu-container, .ML__popover, .MLK__variant-panel, .ML__keyboard')) return;
      this.done('after', false);
    }, 0);
  }

  /** Finished: an empty formula goes away; otherwise the caret goes next to it. */
  done(side: 'before' | 'after' = 'after', focus = true): void {
    if (this.closed) return;
    this.fieldChanged();
    const tex = this.texMode ? (this.source?.value ?? this.host.tex()) : this.host.tex();
    if (!tex.trim()) {
      this.remove();
      return;
    }
    this.host.leave(side, focus);
    // The note's editor closes this as the selection moves; if it didn't, close it here.
    this.close();
  }

  /** The formula goes away. */
  private remove(): void {
    if (this.closed) return;
    this.closeUi();
    this.host.remove();
    this.close();
  }

  private closeUi(): void {
    this.resize?.disconnect();
    this.resize = null;
    for (const c of this.cleanups.splice(0)) c();
    this.bar?.remove();
    this.bar = null;
    const mf = this.mf;
    this.mf = null;
    if (mf) {
      const hadFocus = mf.hasFocus();
      mf.remove();
      if (hadFocus && this.touch) window.mathVirtualKeyboard?.hide({ animate: true });
    }
  }

  /** Back to the typeset formula. */
  close(): void {
    if (this.closed) return;
    // The last keystrokes, if MathLive hasn't told about them yet. (This runs while the note's
    // editor is updating, so the change goes in just after.)
    const last = this.pending();
    if (last !== null) {
      const host = this.host;
      setTimeout(() => host.commit(last), 0);
    }
    this.closed = true;
    if (openEdit === this) {
      openEdit = null;
      tell(false);
    }
    this.closeUi();
    const d = this.host.dom;
    d.classList.remove('math-editing', 'math-loading', 'math-tex');
    this.host.preview.hidden = false;
    this.host.render(this.host.tex());
  }

  /** Someone else changed the formula while it's open here. */
  changedElsewhere(tex: string): void {
    if (this.closed || tex === this.lastTex) return;
    this.lastTex = tex;
    if (this.texMode) {
      if (this.source && this.source.value !== tex) this.source.value = tex;
      this.host.render(tex);
    } else if (this.mf && ml && ml.exportTex(this.mf) !== tex) {
      this.mf.setValue(tex, { silenceNotifications: true });
      this.loadedAs = ml.exportTex(this.mf);
    }
  }
}
