// K1 (DG6, user 2026-12-20): the guideline sizes. One control height (18 px) everywhere, no
// density levels; kit body text 11 px; the UI face is the bundled Geist, loaded from the app.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TITLE_BAR_HEIGHT, TRAFFIC_LIGHT_POSITION } from '../../../shared/title-bar';

const here = dirname(fileURLToPath(import.meta.url));
const tokens = readFileSync(join(here, 'vj-tokens.css'), 'utf8');
const fonts = readFileSync(join(here, 'fonts.css'), 'utf8');
const kit = readFileSync(join(here, '../kit/kit.css'), 'utf8');

/** The value of a `--vj-*` token, following `var(--vj-other)` aliases. */
function token(name: string): string {
  const m = new RegExp(`--vj-${name}:\\s*([^;]+);`).exec(tokens);
  if (!m) throw new Error(`no token --vj-${name}`);
  const value = m[1]!.trim();
  const alias = /^var\(--vj-([a-z0-9-]+)\)$/.exec(value);
  return alias ? token(alias[1]!) : value;
}

describe('guideline sizes (K1)', () => {
  it('every control is 18 px tall: one size token, the active height points at it', () => {
    expect(token('size-control')).toBe('18px');
    expect(token('control-h')).toBe('18px');
    expect(tokens).not.toMatch(/--vj-size-control-(sm|md|lg)/);
  });

  it('there are no density levels', () => {
    for (const css of [tokens, kit]) expect(css).not.toMatch(/data-density/);
  });

  it('kit body text is 11 px', () => {
    expect(token('text-size')).toBe('11px');
  });

  it('the UI face starts with the bundled Geist, loaded from the app (no fetch)', () => {
    expect(token('font-ui')).toMatch(/^'RenderRiffSans',/);
    const face = /@font-face\s*{[^}]*font-family:\s*'RenderRiffSans';[^}]*}/.exec(fonts)?.[0] ?? '';
    expect(face).toContain("url('../assets/fonts/Geist-Variable.woff2')");
    expect(fonts).not.toMatch(/url\(['"]?https?:/);
    expect(fonts).not.toMatch(/Inter/);
  });
});

describe('editor density (UD1, decision 0013 addendum 2026-12-25)', () => {
  it('the header is 32 px, the same as the height the macOS buttons are centred in', () => {
    expect(token('size-header')).toBe(`${TITLE_BAR_HEIGHT}px`);
    expect(TITLE_BAR_HEIGHT).toBe(32);
    expect(TRAFFIC_LIGHT_POSITION.y * 2 + 12).toBe(TITLE_BAR_HEIGHT);
  });

  it('dock tabs are 22 px, section rows 2 px apart', () => {
    expect(token('size-tab')).toBe('22px');
    expect(token('gap-row')).toBe('2px');
  });
});
