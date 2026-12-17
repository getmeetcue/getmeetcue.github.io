import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/ui/styles.css', 'utf8');

function theme(name: string): Record<string, string> {
  const block = new RegExp(`\\[data-theme='${name}'\\] \\{([^}]*)\\}`).exec(css)![1]!;
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]),
  );
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

const TEXT = [
  'text',
  'muted',
  'accent',
  'danger',
  'me',
  ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `spk-${i}`),
];
const GROUNDS = ['bg', 'panel', 'accent-soft'];
const PAIRS = [
  ...TEXT.flatMap((fg) => GROUNDS.map((bg) => [fg, bg])),
  ['on-accent', 'accent'],
  ['warn-text', 'warn-bg'],
  ['text', 'warn-bg'],
  ['bg', 'text'],
  ['text', 'select'],
];

describe.each(['light', 'gray', 'dark'])('the %s theme', (name) => {
  const c = theme(name);
  it.each(PAIRS)('%s on %s passes WCAG AA', (fg, bg) => {
    expect(contrast(c[fg]!, c[bg]!)).toBeGreaterThanOrEqual(4.5);
  });
  it('has every colour', () => {
    expect(Object.keys(c)).toEqual(Object.keys(theme('light')));
  });
});

it('the dark theme is nearly black, not black', () => {
  const bg = theme('dark').bg!;
  expect(bg).not.toBe('#000000');
  expect(luminance(bg)).toBeLessThan(0.01);
});

it('components name no colours, only variables', async () => {
  const { globSync } = await import('node:fs');
  const files = globSync('src/ui/**/*.tsx');
  const named =
    /#[0-9a-f]{3,8}\b|rgba?\(|\b(?:bg|text|border|fill|stroke)-(?:white|black|gray|slate|zinc|red|green|blue)\b|\/\d+\b(?=[^']*backdrop)/i;
  const offenders = files.filter((f) =>
    readFileSync(f, 'utf8')
      .split('\n')
      // A picture is drawn on white before it is turned into a JPEG: that is not the page.
      .some((l) => named.test(l) && !l.includes("fillStyle = '#fff'")),
  );
  expect(offenders).toEqual([]);
});
