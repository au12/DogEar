import { signal } from '@preact/signals';

export interface Appearance {
  theme: 'system' | 'light' | 'dark';
  size: 'small' | 'medium' | 'large';
  width: 'narrow' | 'wide';
  /** Where a note's column sits on a wide screen. */
  align: 'left' | 'center';
}

const KEY = 'dogear.appearance';

function load(): Appearance {
  try {
    return { theme: 'system', size: 'medium', width: 'narrow', align: 'left', ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Appearance>) };
  } catch {
    return { theme: 'system', size: 'medium', width: 'narrow', align: 'left' };
  }
}

export const appearance = signal<Appearance>(load());
const media = window.matchMedia('(prefers-color-scheme: dark)');

function paint(a: Appearance): void {
  const root = document.documentElement;
  const dark = a.theme === 'dark' || (a.theme === 'system' && media.matches);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.size = a.size;
  root.dataset.width = a.width;
  root.dataset.align = a.align;
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', dark ? '#15171c' : '#ecedea');
}

export function applyAppearance(a: Appearance): void {
  appearance.value = a;
  localStorage.setItem(KEY, JSON.stringify(a));
  paint(a);
}

media.addEventListener('change', () => paint(appearance.value));
paint(appearance.value);
