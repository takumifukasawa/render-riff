// CE-kit (decision 0033 D10): the curve hues are tokens, readable on the lane (>= 3:1), apart from
// the Record red / invalid mark, and apart from each other where the viewer must tell them apart.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, '../styles/vj-tokens.css'), 'utf8');
const hex = (name: string): string => {
  const m = new RegExp(`--vj-${name}:\\s*(#[0-9a-fA-F]{6}|var\\(--vj-([a-z0-9-]+)\\))\\s*;`).exec(
    css,
  );
  if (!m) throw new Error(`no token --vj-${name}`);
  return m[2] ? hex(m[2]) : m[1]!;
};
const lum = (h: string): number => {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const l = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const hue = (h: string): { hue: number; sat: number } => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  let t = 0;
  if (d > 0) {
    if (mx === r) t = ((g - b) / d + 6) % 6;
    else if (mx === g) t = (b - r) / d + 2;
    else t = (r - g) / d + 4;
  }
  return { hue: t * 60, sat: mx === 0 ? 0 : d / mx };
};
const apart = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
};

const NAMES = ['x', 'y', 'z', 'w', ...Array.from({ length: 8 }, (_, i) => `scalar-${i + 1}`)].map(
  (n) => `timeline-curve-${n}`,
);

describe('timeline curve tokens', () => {
  it.each(NAMES)('%s is >= 3:1 on the lane', (n) => {
    expect(contrast(hex(n), hex('timeline-lane-bg'))).toBeGreaterThanOrEqual(3);
  });
  it.each(NAMES)('%s is not the Record red / invalid mark (hue >= 25 deg away)', (n) => {
    const c = hue(hex(n));
    for (const red of ['timeline-playhead', 'timeline-invalid']) {
      const r = hue(hex(red));
      // a near-grey curve (scalar fallback) has no hue to confuse
      if (c.sat >= 0.25) expect(apart(c.hue, r.hue), `${n} vs ${red}`).toBeGreaterThanOrEqual(25);
    }
  });
  it('the four vector channels are 40 deg apart in hue', () => {
    const h = ['x', 'y', 'z', 'w'].map((c) => hue(hex(`timeline-curve-${c}`)).hue);
    for (let i = 0; i < 4; i++)
      for (let j = i + 1; j < 4; j++)
        expect(apart(h[i]!, h[j]!), `${i} vs ${j}`).toBeGreaterThanOrEqual(40);
  });
  it('no two curve tokens are the same colour', () => {
    expect(new Set(NAMES.map(hex)).size).toBe(NAMES.length);
  });
  it('the grid / handle marks exist and the handle reads on the lane', () => {
    expect(contrast(hex('timeline-curve-handle'), hex('timeline-lane-bg'))).toBeGreaterThanOrEqual(
      3,
    );
    expect(css).toMatch(/--vj-timeline-curve-grid:/);
    expect(css).toMatch(/--vj-timeline-curve-zero:/);
    expect(css).toMatch(/--vj-timeline-curve-ease-shade:/);
  });
});
