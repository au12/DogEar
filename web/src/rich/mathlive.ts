import { MathfieldElement, type VirtualKeyboardLayout } from 'mathlive';
import 'katex/dist/katex.min.css';
import { cleanTex } from './mathtex';

/**
 * MathLive, the visual formula editor, set up for DogEar. Loaded the first time a formula is
 * edited (it's big). Formulas are typeset with the KaTeX fonts the notes already use, there are
 * no sounds, and on a touch screen it brings its own keyboard, laid out for writing formulas
 * rather than for typing LaTeX.
 */

// The KaTeX fonts come with KaTeX's stylesheet; MathLive needn't fetch its own copy.
MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;
MathfieldElement.keypressSound = null;
MathfieldElement.plonkSound = null;
MathfieldElement.keypressVibration = true;

export { MathfieldElement };

/** A keycap that inserts LaTeX and shows it typeset. */
type Key = string | Record<string, unknown>;

const k = (latex: string, extra: Record<string, unknown> = {}): Key => ({ latex, ...extra });

/** A key that shows one thing and inserts another (placeholders shown as boxes). */
const t = (insert: string, label: string, extra: Record<string, unknown> = {}): Key => ({ insert, latex: label, ...extra });

const BOX = '\\placeholder{}';

/** The main layer: numbers, the usual operators, and the shapes formulas are made of. */
const basics: VirtualKeyboardLayout = {
  id: 'dogear-basics',
  label: '123',
  tooltip: 'Numbers and basics',
  rows: [
    [
      k('x', { shift: 'a', variants: ['y', 'z', 't', 'a', 'b', 'c', 'n', 'k', 'r'] }),
      k('y', { shift: 'b', variants: ['x', 'z', 'u', 'v', 'w'] }),
      '[separator-5]',
      '[7]',
      '[8]',
      '[9]',
      t('\\frac{#0}{#?}', `\\frac{${BOX}}{${BOX}}`, { class: 'small', shift: { latex: '/', insert: '/' }, tooltip: 'Fraction' }),
      '[separator-5]',
      t('#@^{2}', `${BOX}^2`, { shift: t('#@^{3}', `${BOX}^3`), tooltip: 'Squared' }),
      t('#@^{#?}', `${BOX}^{${BOX}}`, { shift: t('#@^{-1}', `${BOX}^{-1}`), tooltip: 'Power' }),
      t('\\sqrt{#0}', `\\sqrt{${BOX}}`, { shift: t('\\sqrt[3]{#0}', `\\sqrt[3]{${BOX}}`), tooltip: 'Square root' }),
    ],
    [
      { latex: '(', label: '(', shift: { latex: '[', label: '[' } },
      { latex: ')', label: ')', shift: { latex: ']', label: ']' } },
      '[separator-5]',
      '[4]',
      '[5]',
      '[6]',
      k('\\times', { shift: '\\div', variants: ['\\div', '\\ast', '\\otimes'] }),
      '[separator-5]',
      t('#@_{#?}', `${BOX}_{${BOX}}`, { shift: t('#@_{#?}^{#?}', `${BOX}_{${BOX}}^{${BOX}}`), tooltip: 'Subscript' }),
      t('\\sqrt[#?]{#0}', `\\sqrt[${BOX}]{${BOX}}`, { tooltip: 'Root' }),
      k('\\pi', { shift: '\\theta', variants: ['\\theta', '\\varphi', '\\omega', '\\Delta', '\\mu', '\\Omega', '\\lambda'] }),
    ],
    [
      k('<', { shift: '\\le', variants: ['\\le', '\\ll', '\\lt'] }),
      k('>', { shift: '\\ge', variants: ['\\ge', '\\gg'] }),
      '[separator-5]',
      '[1]',
      '[2]',
      '[3]',
      k('-', { shift: '\\pm', variants: ['\\pm', '\\mp'] }),
      '[separator-5]',
      k('\\pm', { shift: '\\mp' }),
      k('\\cdot', { shift: '\\%', variants: ['\\%', '\\degree', '\\prime'] }),
      { label: '[backspace]', width: 1 },
    ],
    [
      { label: '[shift]', width: 2 },
      '[separator-5]',
      '[0]',
      '[.]',
      k('=', { shift: '\\ne', variants: ['\\ne', '\\approx', '\\equiv', '\\coloneq'] }),
      '[+]',
      '[separator-5]',
      '[left]',
      '[right]',
      { label: '[action]', width: 1 },
    ],
  ],
};

/** Functions, calculus and accents. */
const functions: VirtualKeyboardLayout = {
  id: 'dogear-functions',
  label: 'f(x)',
  labelClass: 'MLK__tex-math',
  tooltip: 'Functions and calculus',
  rows: [
    [
      t('\\sin\\left(#0\\right)', '\\sin', { class: 'small', shift: t('\\sin^{-1}\\left(#0\\right)', '\\sin^{-1}') }),
      t('\\cos\\left(#0\\right)', '\\cos', { class: 'small', shift: t('\\cos^{-1}\\left(#0\\right)', '\\cos^{-1}') }),
      t('\\tan\\left(#0\\right)', '\\tan', { class: 'small', shift: t('\\tan^{-1}\\left(#0\\right)', '\\tan^{-1}') }),
      '[separator-5]',
      t('\\log_{#?}\\left(#0\\right)', `\\log_{${BOX}}`, { class: 'small', shift: t('\\log_{10}\\left(#0\\right)', '\\log_{10}') }),
      t('\\ln\\left(#0\\right)', '\\ln', { class: 'small' }),
      t('\\mathrm{e}^{#?}', `\\mathrm{e}^{${BOX}}`, { tooltip: 'e to the power' }),
      '[separator-5]',
      t('\\sum_{#?}^{#?}', '\\sum', { class: 'small', tooltip: 'Sum', variants: [{ latex: '\\sum_{i=1}^{n}', class: 'small' }, { latex: '\\prod_{#?}^{#?}', class: 'small' }] }),
      t('\\prod_{#?}^{#?}', '\\prod', { class: 'small', tooltip: 'Product' }),
      t('\\lim_{#?\\to#?}', `\\lim_{${BOX}\\to${BOX}}`, { class: 'small', tooltip: 'Limit' }),
    ],
    [
      t('\\left|#0\\right|', `\\left|${BOX}\\right|`, { tooltip: 'Absolute value', shift: t('\\left\\|#0\\right\\|', `\\left\\|${BOX}\\right\\|`) }),
      t('#@!', `${BOX}!`, { tooltip: 'Factorial' }),
      t('\\binom{#?}{#?}', `\\binom{${BOX}}{${BOX}}`, { class: 'small', tooltip: 'Binomial' }),
      '[separator-5]',
      t('\\int_{#?}^{#?}#0\\,\\mathrm{d}x', '\\int_a^b', { class: 'small', tooltip: 'Integral', shift: t('\\int #0\\,\\mathrm{d}x', '\\int'), variants: [{ latex: '\\iint', class: 'small' }, { latex: '\\oint', class: 'small' }] }),
      t('\\frac{\\mathrm{d}}{\\mathrm{d}x}', '\\frac{\\mathrm{d}}{\\mathrm{d}x}', { class: 'small', tooltip: 'Derivative', shift: t('\\frac{\\partial}{\\partial x}', '\\frac{\\partial}{\\partial x}', { class: 'small' }) }),
      k('\\partial', { shift: '\\nabla' }),
      '[separator-5]',
      k('\\infty'),
      k('\\Delta', { shift: '\\delta' }),
      k('\\degree', { shift: '\\prime' }),
    ],
    [
      t('\\overline{#0}', `\\overline{${BOX}}`, { tooltip: 'Bar (mean)' }),
      t('\\vec{#0}', `\\vec{${BOX}}`, { tooltip: 'Vector', shift: t('\\overrightarrow{#0}', `\\overrightarrow{${BOX}}`) }),
      t('\\hat{#0}', `\\hat{${BOX}}`, { tooltip: 'Hat' }),
      '[separator-5]',
      t('\\dot{#0}', `\\dot{${BOX}}`, { tooltip: 'Dot (rate)', shift: t('\\ddot{#0}', `\\ddot{${BOX}}`) }),
      t("#@'", `${BOX}'`, { tooltip: 'Prime' }),
      t('\\text{#0}', '\\text{abc}', { class: 'small', tooltip: 'Words (units, labels)' }),
      '[separator-5]',
      t('\\begin{pmatrix}#0 & #?\\\\ #? & #?\\end{pmatrix}', '\\begin{pmatrix}\\square&\\square\\\\\\square&\\square\\end{pmatrix}', { class: 'small', tooltip: 'Matrix' }),
      t('\\begin{cases}#0 & #?\\\\ #? & #?\\end{cases}', '\\begin{cases}\\square\\\\\\square\\end{cases}', { class: 'small', tooltip: 'Cases' }),
      { label: '[backspace]', width: 1 },
    ],
    [
      { label: '[shift]', width: 2 },
      '[separator-5]',
      k(','),
      k(':'),
      k('\\to', { shift: '\\Rightarrow' }),
      k('\\approx', { shift: '\\propto' }),
      '[separator-5]',
      '[left]',
      '[right]',
      { label: '[action]', width: 1 },
    ],
  ],
};

/** Comparisons, sets, logic and arrows. */
const relations: VirtualKeyboardLayout = {
  id: 'dogear-relations',
  label: '≤ ∈ →',
  labelClass: 'MLK__tex',
  tooltip: 'Comparisons, sets and arrows',
  rows: [
    ['\\le', '\\ge', '\\ne', '\\approx', '\\equiv', '\\propto', '\\sim', '\\ll', '\\gg', '\\cong'].map((l) => k(l)),
    ['\\in', '\\notin', '\\subset', '\\subseteq', '\\cup', '\\cap', '\\emptyset', '\\forall', '\\exists', '\\neg'].map((l) => k(l)),
    [...['\\to', '\\leftarrow', '\\leftrightarrow', '\\Rightarrow', '\\Leftrightarrow', '\\perp', '\\parallel', '\\angle', '\\therefore'].map((l) => k(l)), { label: '[backspace]', width: 1 }],
    [...['\\mathbb{N}', '\\mathbb{Z}', '\\mathbb{Q}', '\\mathbb{R}', '\\mathbb{C}', '\\land', '\\lor'].map((l) => k(l)), '[left]', '[right]', { label: '[action]', width: 1 }],
  ],
};

const UPPER: Record<string, string> = { gamma: 'Gamma', delta: 'Delta', theta: 'Theta', lambda: 'Lambda', xi: 'Xi', pi: 'Pi', sigma: 'Sigma', upsilon: 'Upsilon', varphi: 'Phi', phi: 'Phi', psi: 'Psi', omega: 'Omega' };
const greekKey = (name: string): Key => {
  // \omicron isn't in KaTeX: it's the letter o.
  const latex = name === 'omicron' ? 'o' : `\\${name}`;
  const up = UPPER[name];
  return { latex, class: 'hide-shift', ...(up ? { shift: { latex: `\\${up}` } } : {}) };
};

/** Greek letters in alphabetical order (ε and φ as engineers write them); shift for capitals. */
const greek: VirtualKeyboardLayout = {
  id: 'dogear-greek',
  label: 'αβγ',
  labelClass: 'MLK__tex-math',
  tooltip: 'Greek letters',
  rows: [
    ['alpha', 'beta', 'gamma', 'delta', 'varepsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa'].map(greekKey),
    ['lambda', 'mu', 'nu', 'xi', 'omicron', 'pi', 'rho', 'sigma', 'tau', 'upsilon'].map(greekKey),
    [{ label: '[shift]', width: 1.5 }, ...['varphi', 'chi', 'psi', 'omega', 'vartheta'].map(greekKey), k('\\ell'), k('\\hbar'), { label: '[backspace]', width: 1.5 }],
    [k('\\epsilon'), k('\\phi'), k('\\varpi'), k('\\varrho'), k('\\varsigma'), k('\\partial'), k('\\nabla'), '[left]', '[right]', { label: '[action]', width: 1 }],
  ],
};

let configured = false;

/** The keyboard on touch screens: DogEar's layouts, then letters. */
export function setUpKeyboard(): void {
  if (configured) return;
  configured = true;
  const kb = window.mathVirtualKeyboard;
  if (!kb) return;
  kb.layouts = [basics, functions, relations, greek, 'alphabetic'];
  kb.editToolbar = 'default';
}

// ---------------------------------------------------------------- writing it back as LaTeX

/**
 * The formula as LaTeX that KaTeX (and so every DogEar page, and Joplin) can typeset: MathLive's
 * own shorthands (\differentialD, \exponentialE…) written out ("latex-expanded"), and its
 * empty slots left empty.
 */
export function exportTex(mf: MathfieldElement): string {
  return cleanTex(mf.getValue('latex-expanded'));
}

/** Whether MathLive understood all of a formula (if not, it's edited as LaTeX, so nothing in it is lost). */
export function understands(mf: MathfieldElement): boolean {
  return mf.errors.length === 0;
}
