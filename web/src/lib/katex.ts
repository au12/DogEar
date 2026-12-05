import katex from 'katex';
import 'katex/dist/katex.min.css';

const OPTIONS = { throwOnError: false, strict: 'ignore' as const, trust: false, output: 'htmlAndMathml' as const };

/** Renders TeX into an element (DOM-built, so the page's style policy allows it). */
export function typesetInto(el: HTMLElement, tex: string, display: boolean): void {
  try {
    katex.render(tex, el, { ...OPTIONS, displayMode: display });
    el.classList.remove('math-error');
  } catch {
    el.textContent = tex;
    el.classList.add('math-error');
  }
}

/** Typesets every `.math[data-tex]` placeholder under `root`. */
export function typeset(root: HTMLElement): void {
  for (const el of root.querySelectorAll<HTMLElement>('.math[data-tex]')) {
    if (el.dataset.typeset === '1') continue;
    typesetInto(el, el.dataset.tex ?? '', el.classList.contains('math-display'));
    el.dataset.typeset = '1';
  }
}
