// Decision 0013 for raw Tailwind palette classes (V03, review: contrast.test.ts checked only the
// --vj token pairs, so a `text-neutral-500` or a borderless `bg-neutral-800` control slipped by).
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  contrastLinear,
  hexToLinear,
  oklchToLinear,
  rawClassUses,
  unoutlinedFills,
  tailwindPalette,
  type ClassUse,
} from './raw-class-contrast';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..');
const require = createRequire(import.meta.url);
const palette = tailwindPalette(
  readFileSync(join(dirname(require.resolve('tailwindcss/package.json')), 'theme.css'), 'utf8'),
);
const tokens = readFileSync(join(here, 'vj-tokens.css'), 'utf8');
const token = (name: string) => {
  const m = new RegExp(`--vj-${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(tokens);
  if (!m) throw new Error(`no hex token --vj-${name}`);
  return hexToLinear(m[1]!);
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return sources(p);
    return /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name) ? [p] : [];
  });
}

const uses: ClassUse[] = sources(src).flatMap((f) =>
  rawClassUses(relative(src, f), readFileSync(f, 'utf8')),
);

/**
 * Known findings in files another fix task owns (V01: ErrorStrip / DiagnosticsPanel), as
 * `file:class` -> why. Remove an entry once its file is fixed.
 */
const KNOWN: Record<string, string> = {
  'editor/DiagnosticsPanel.tsx:bg-neutral-950': 'the WGSL source block, not a control',
  'editor/ErrorStrip.tsx:bg-red-900': 'the stage label on the red strip, not a control',
};

function ratio(u: ClassUse): number {
  const fg = palette.get(u.color);
  if (!fg) throw new Error(`unknown Tailwind colour ${u.color} (${u.file}:${u.line})`);
  const bg = 'raw' in u.bg ? palette.get(u.bg.raw) : token(u.bg.token);
  if (!bg) throw new Error(`unknown fill ${JSON.stringify(u.bg)} (${u.file}:${u.line})`);
  return contrastLinear(fg, bg);
}

describe('raw Tailwind class contrast (decision 0013, V03)', () => {
  it('reads the palette (oklch) like a browser would', () => {
    // neutral-800 = #262626, red-400 ~ #ff6467 (Tailwind v4 docs)
    expect(contrastLinear(palette.get('neutral-800')!, hexToLinear('#262626'))).toBeCloseTo(1, 1);
    expect(contrastLinear(oklchToLinear(0.704, 0.191, 22.216), hexToLinear('#ff6467'))).toBeCloseTo(
      1,
      1,
    );
    // UI03 moved every panel to role tokens, so the tree has (almost) no raw palette class left:
    // the scan is proven on a sample instead of a count of the tree
    expect(
      rawClassUses('x.tsx', 'const a = <div className="text-neutral-500 bg-neutral-800" />;')
        .length,
    ).toBeGreaterThan(0);
  });

  it('finds the fill of the same class string, and template alternatives', () => {
    const r = rawClassUses(
      'x.tsx',
      [
        "const a = 'rounded bg-amber-900 text-amber-200';",
        "const b = `px-1 ${on ? 'text-red-400' : 'text-amber-300'}`;",
        "const c = 'hover:text-white bg-red-500/40 text-red-100';",
        "const d = 'border-b border-neutral-800';",
        "const e = 'rounded border border-neutral-800 bg-vj-control-bg';",
      ].join('\n'),
    );
    expect(r).toEqual([
      { file: 'x.tsx', line: 1, kind: 'text', color: 'amber-200', bg: { raw: 'amber-900' } },
      { file: 'x.tsx', line: 2, kind: 'text', color: 'red-400', bg: { token: 'panel' } },
      { file: 'x.tsx', line: 2, kind: 'text', color: 'amber-300', bg: { token: 'panel' } },
      // d: a divider (side border) is decorative; e: a control outline is checked
      { file: 'x.tsx', line: 5, kind: 'border', color: 'neutral-800', bg: { token: 'control-bg' } },
    ]);
  });

  it('every raw text class >= 4.5:1 and border class >= 3:1 on its fill', () => {
    const bad = uses
      .map((u) => ({ u, r: ratio(u) }))
      .filter(({ u, r }) => r < (u.kind === 'text' ? 4.5 : 3))
      .filter(({ u }) => !(`${u.file}:${u.kind}-${u.color}` in KNOWN))
      .map(
        ({ u, r }) =>
          `${u.file}:${u.line} ${u.kind}-${u.color} on ${JSON.stringify(u.bg)}: ${r.toFixed(2)}`,
      );
    expect(bad).toEqual([]);
  });

  it('a rounded control with a raw fill and no border stands out >= 3:1 from the panel', () => {
    expect(
      unoutlinedFills(
        'x.tsx',
        "a = 'rounded bg-neutral-700';\nb = 'rounded border bg-neutral-700';\nc = 'rounded bg-neutral-700 ring-1';",
      ),
    ).toEqual([{ file: 'x.tsx', line: 1, fill: 'neutral-700' }]);
    const bad = sources(src)
      .flatMap((f) => unoutlinedFills(relative(src, f), readFileSync(f, 'utf8')))
      .map((u) => ({ u, r: contrastLinear(palette.get(u.fill)!, token('panel')) }))
      .filter(({ r }) => r < 3)
      .filter(({ u }) => !(`${u.file}:bg-${u.fill}` in KNOWN))
      .map(({ u, r }) => `${u.file}:${u.line} bg-${u.fill} without border: ${r.toFixed(2)}`);
    expect(bad).toEqual([]);
  });
});
