import { useSyncExternalStore } from 'react';

export const THEMES = ['light', 'gray', 'dark', 'system'] as const;
export type ThemeChoice = (typeof THEMES)[number];
type Theme = Exclude<ThemeChoice, 'system'>;

/** Read by site/public/theme.js too, before the page is drawn. */
const KEY = 'meetcue.theme';
const FADE_MS = 200;

const dark = matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();
let choice = read();
let fading = 0;

function read(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return THEMES.includes(v as ThemeChoice) ? (v as ThemeChoice) : 'system';
  } catch {
    return 'system';
  }
}

const resolve = (c: ThemeChoice): Theme => (c === 'system' ? (dark.matches ? 'dark' : 'light') : c);

/** Only the attribute on <html> changes: nothing on the page is drawn anew by React. */
function apply(fade: boolean): void {
  const root = document.documentElement;
  const next = resolve(choice);
  if (root.dataset.theme === next) return;
  if (fade) {
    root.classList.add('theme-fade');
    clearTimeout(fading);
    fading = window.setTimeout(() => root.classList.remove('theme-fade'), FADE_MS);
  }
  root.dataset.theme = next;
}

function set(c: ThemeChoice, fade: boolean): void {
  choice = c;
  apply(fade);
  for (const l of listeners) l();
}

export function setTheme(c: ThemeChoice): void {
  try {
    localStorage.setItem(KEY, c);
  } catch {
    // Kept until the tab is closed.
  }
  set(c, true);
}

dark.addEventListener('change', () => choice === 'system' && apply(true));
// Chosen in another page of the site.
addEventListener('storage', (e) => e.key === KEY && set(read(), true));
apply(false);

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useTheme = (): ThemeChoice => useSyncExternalStore(subscribe, () => choice);
