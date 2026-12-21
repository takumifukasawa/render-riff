import { describe, expect, it } from 'vitest';
import {
  FXAA_CONSTANTS_WGSL,
  FXAA_EDGE_THRESHOLD_MIN,
  FXAA_SEARCH_STEPS,
  fxaaPixel,
  imageSampler,
} from './fxaa-math';
import { FXAA_WGSL } from './fxaa';
import { luma, type Rgb } from './post-math';

const grey = (x: number): Rgb => [x, x, x];

/** Run FXAA over a whole `w` x `h` image given by `f(x, y)`. */
function run(w: number, h: number, f: (x: number, y: number) => Rgb) {
  const img: Rgb[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img.push(f(x, y));
  const sample = imageSampler(img, w, h);
  const out: Rgb[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.push(fxaaPixel(sample, x, y));
  return { img, out, at: (x: number, y: number) => out[y * w + x]! };
}

describe('fxaaPixel (CPU reference, FXAA 3.x algorithm)', () => {
  it('leaves a flat image untouched', () => {
    const { img, out } = run(8, 8, () => [0.4, 0.5, 0.6]);
    expect(out).toEqual(img);
  });

  it('leaves contrast below the threshold untouched (absolute floor in the darks)', () => {
    const lo = FXAA_EDGE_THRESHOLD_MIN * 0.5;
    const { img, out } = run(8, 8, (x) => grey(x < 4 ? 0.05 : 0.05 + lo));
    expect(out).toEqual(img);
  });

  it('barely touches an axis-aligned pixel-exact edge (only the sub-pixel term, < 0.1)', () => {
    const { img, out } = run(10, 10, (x) => grey(x < 5 ? 0 : 1));
    for (let i = 0; i < img.length; i++)
      expect(Math.abs(out[i]![0] - img[i]![0])).toBeLessThan(0.1);
    // away from the edge it is exact
    expect(out[0]![0]).toBe(0);
    expect(out[9]![0]).toBe(1);
  });

  it('smooths a stair-step diagonal edge: edge pixels move toward the other side', () => {
    const f = (x: number, y: number) => grey(x + y < 8 ? 0 : 1);
    const { img, out } = run(10, 10, f);
    let changed = 0;
    for (let i = 0; i < img.length; i++) {
      const before = img[i]![0];
      const after = out[i]![0];
      // never leaves the range of its neighbourhood (here 0..1) and stays finite
      expect(after).toBeGreaterThanOrEqual(0);
      expect(after).toBeLessThanOrEqual(1);
      if (Math.abs(after - before) > 1e-6) changed++;
    }
    expect(changed).toBeGreaterThan(8);
    // pixels far from the edge are exactly unchanged
    expect(out[0]![0]).toBe(0);
    expect(out[99]![0]).toBe(1);
    // an edge pixel on the dark side is lifted, one on the light side is lowered
    const darkEdge = out[3 * 10 + 4]![0]; // x + y = 7: dark, touches the edge
    const lightEdge = out[4 * 10 + 4]![0]; // x + y = 8: light, touches the edge
    expect(darkEdge).toBeGreaterThan(0);
    expect(lightEdge).toBeLessThan(1);
  });

  it('is monotone: the smoothed stair step keeps dark-before-light ordering along the edge normal', () => {
    const { at } = run(12, 12, (x, y) => grey(x + y < 12 ? 0 : 1));
    for (let d = 3; d < 9; d++) {
      const a = at(d, 11 - d - 1)!; // x + y = 10 (dark side, two away)
      const b = at(d, 11 - d)!; // x + y = 11 (dark, at the edge)
      const c = at(d, 12 - d)!; // x + y = 12 (light, at the edge)
      expect(a[0]).toBeLessThanOrEqual(b[0] + 1e-9);
      expect(b[0]).toBeLessThanOrEqual(c[0] + 1e-9);
    }
  });

  it('is mirror symmetric (left-right) on an anti-symmetric edge image', () => {
    const w = 12;
    const f = (x: number, y: number) => grey(x + y < 12 ? 0 : 1);
    const a = run(w, w, f);
    // mirror the image horizontally: x -> w - 1 - x, the edge flips direction
    const b = run(w, w, (x, y) => f(w - 1 - x, y));
    for (let y = 0; y < w; y++)
      for (let x = 0; x < w; x++) expect(b.at(w - 1 - x, y)[0]).toBeCloseTo(a.at(x, y)[0], 9);
  });

  it('blends an isolated bright pixel (sub-pixel aliasing) toward its surroundings', () => {
    const { at } = run(9, 9, (x, y) => grey(x === 4 && y === 4 ? 1 : 0));
    const c = at(4, 4)[0];
    expect(c).toBeLessThan(1);
    expect(c).toBeGreaterThan(0.1);
    expect(at(4, 3)[0]).toBeGreaterThan(0);
  });

  it('is deterministic and keeps colour: output channels stay inside the neighbourhood range', () => {
    const f = (x: number, y: number): Rgb => (x + y < 9 ? [0.9, 0.1, 0.1] : [0.1, 0.1, 0.9]);
    const { out } = run(10, 10, f);
    for (const c of out) {
      expect(c[0]).toBeGreaterThanOrEqual(0.1 - 1e-9);
      expect(c[0]).toBeLessThanOrEqual(0.9 + 1e-9);
      expect(c[1]).toBeCloseTo(0.1, 9);
    }
    expect(run(10, 10, f).out).toEqual(out);
  });

  it('luma of a smoothed edge pixel lies between the two sides', () => {
    const { at } = run(10, 10, (x, y) => grey(x + y < 9 ? 0.1 : 0.8));
    for (let x = 1; x < 9; x++) {
      const l = luma(at(x, 9 - x));
      expect(l).toBeGreaterThanOrEqual(0.1 - 1e-9);
      expect(l).toBeLessThanOrEqual(0.8 + 1e-9);
    }
  });
});

describe('FXAA WGSL shares the reference constants', () => {
  it('embeds the thresholds and every search step', () => {
    expect(FXAA_CONSTANTS_WGSL).toContain('FXAA_THRESHOLD_MIN: f32 = 0.0312');
    expect(FXAA_CONSTANTS_WGSL).toContain(
      `array<f32, ${FXAA_SEARCH_STEPS.length}>(1.0, 1.0, 1.0, 1.0, 1.0, 1.5, 2.0, 2.0, 2.0, 2.0, 4.0, 8.0)`,
    );
    expect(FXAA_WGSL).toContain(`i < ${FXAA_SEARCH_STEPS.length}u`);
  });
});
