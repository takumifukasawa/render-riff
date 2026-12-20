import { describe, expect, it } from 'vitest';
import {
  acesHill,
  BLOOM_BLUR_WEIGHTS,
  bloomLevelWeights,
  brightPass,
  finite,
  gaussianWeights,
  karisWeight,
  narkowicz,
  pbrNeutral,
  POST_COMMON_WGSL,
  POST_MAX,
  rrtOdtFit,
  tonemap,
  TONEMAP_MODES,
  type Rgb,
} from './post-math';

const grey = (x: number): Rgb => [x, x, x];

describe('tonemap curves (CPU reference)', () => {
  it('ACES Hill fit: black stays black, monotone in grey, saturates to <= 1', () => {
    expect(acesHill(grey(0))[0]).toBeCloseTo(0, 3);
    let prev = -1;
    for (const x of [0, 0.01, 0.18, 0.5, 1, 2, 10, 100, 1000]) {
      const y = acesHill(grey(x));
      expect(y[0]).toBeGreaterThanOrEqual(prev);
      for (const c of y) expect(c).toBeLessThanOrEqual(1);
      prev = y[0];
    }
    // ACES puts scene mid grey at ~10 % of display white (~10 nits of 100): 0.18 -> 0.106,
    // 1 -> 0.619, 10 -> 0.974 (display-linear), 100 -> 1
    expect(acesHill(grey(0.18))[0]).toBeCloseTo(0.1056, 4);
    expect(acesHill(grey(1))[0]).toBeCloseTo(0.6191, 4);
    expect(acesHill(grey(10))[0]).toBeCloseTo(0.9738, 4);
    expect(acesHill(grey(100))[0]).toBeGreaterThan(0.99);
    // the fit itself: rrtOdtFit(0) is slightly negative (clamped by saturate)
    expect(rrtOdtFit(0)).toBeLessThan(0);
  });

  it('Narkowicz fit: published coefficients', () => {
    expect(narkowicz(grey(0))[0]).toBe(0);
    expect(narkowicz(grey(1))[0]).toBeCloseTo((2.51 + 0.03) / (2.43 + 0.59 + 0.14), 6);
    expect(narkowicz(grey(1e4))[0]).toBe(1);
  });

  it('PBR Neutral: identity below the compression start (apart from the toe offset), compresses above', () => {
    const y = pbrNeutral([0.5, 0.3, 0.2]);
    // min channel 0.2 >= 0.08: offset 0.04 subtracted, peak 0.46 < 0.76: no compression
    expect(y[0]).toBeCloseTo(0.46, 6);
    expect(y[1]).toBeCloseTo(0.26, 6);
    expect(pbrNeutral(grey(10))[0]).toBeLessThanOrEqual(1);
    expect(pbrNeutral(grey(10))[0]).toBeGreaterThan(0.95);
    expect(pbrNeutral(grey(0))[0]).toBe(0);
  });

  it('tonemap(): exposure in EV, guard first, every mode finite in [0, 1]', () => {
    expect(tonemap(grey(0.5), 'none', 1)[0]).toBeCloseTo(1, 9);
    expect(tonemap(grey(0.5), 'none', -1)[0]).toBeCloseTo(0.25, 9);
    for (const m of TONEMAP_MODES)
      for (const x of [NaN, Infinity, -Infinity, -5, 0, 1e30]) {
        const y = tonemap(grey(x), m);
        for (const c of y) {
          expect(Number.isFinite(c), `${m} ${x}`).toBe(true);
          expect(c).toBeGreaterThanOrEqual(0);
          expect(c).toBeLessThanOrEqual(1);
        }
      }
    // +Inf counts as the brightest value, NaN as black
    expect(tonemap(grey(Infinity), 'aces')[0]).toBeGreaterThan(0.99);
    expect(tonemap(grey(NaN), 'aces')[0]).toBeCloseTo(0, 3);
  });

  it('finite(): the NaN / Inf guard', () => {
    expect(finite(NaN)).toBe(0);
    expect(finite(-Infinity)).toBe(0);
    expect(finite(Infinity)).toBe(POST_MAX);
    expect(finite(1e9)).toBe(POST_MAX);
    expect(finite(-1)).toBe(0);
    expect(finite(2.5)).toBe(2.5);
  });

  it('the WGSL library declares every curve and the guard', () => {
    for (const fn of ['finite3', 'acesHill', 'narkowicz', 'pbrNeutral', 'tonemapCurve', 'luma'])
      expect(POST_COMMON_WGSL).toContain(`fn ${fn}(`);
  });
});

describe('bloom math (CPU reference)', () => {
  it('bright pass: 0 below threshold - knee, C1 soft knee, linear above threshold + knee', () => {
    const t = 1;
    const k = 0.5;
    expect(brightPass(grey(0.49), t, k)).toEqual([0, 0, 0]);
    // above the knee: c * (br - t) / br
    expect(brightPass(grey(3), t, k)[0]).toBeCloseTo(2, 4);
    // continuous at both knee ends
    expect(brightPass(grey(t - k + 1e-6), t, k)[0]).toBeCloseTo(0, 5);
    expect(brightPass(grey(t + k), t, k)[0]).toBeCloseTo(k, 3);
    // monotone through the knee
    let prev = 0;
    for (let x = 0.5; x <= 1.6; x += 0.05) {
      const y = brightPass(grey(x), t, k)[0];
      expect(y).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = y;
    }
    // hard threshold
    expect(brightPass(grey(0.99), 1, 0)[0]).toBe(0);
    // hue kept (scaled by the max channel)
    const c = brightPass([4, 2, 1], t, k);
    expect(c[1] / c[0]).toBeCloseTo(0.5, 9);
  });

  it('Karis weight: 1 for black, falls with luma', () => {
    expect(karisWeight([0, 0, 0])).toBe(1);
    expect(karisWeight(grey(1))).toBeCloseTo(0.5, 9);
    expect(karisWeight(grey(100))).toBeLessThan(karisWeight(grey(10)));
  });

  it('Gaussian weights: normalised, symmetric, peak in the middle, falling outwards', () => {
    for (const [r, s] of [
      [4, 2],
      [2, 1],
      [6, 3],
    ] as const) {
      const w = gaussianWeights(r, s);
      expect(w).toHaveLength(2 * r + 1);
      expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
      for (let i = 0; i < w.length; i++) expect(w[i]).toBeCloseTo(w[w.length - 1 - i]!, 12);
      for (let i = 0; i < r; i++) expect(w[i]!).toBeLessThan(w[i + 1]!);
      // ratio of neighbours = exp(-(2k+1) / (2 s^2))
      expect(w[r + 1]! / w[r]!).toBeCloseTo(Math.exp(-1 / (2 * s * s)), 12);
    }
    expect(BLOOM_BLUR_WEIGHTS).toEqual(gaussianWeights(4, 2));
    expect(() => gaussianWeights(-1, 1)).toThrow();
    expect(() => gaussianWeights(2, 0)).toThrow();
  });

  it('level weights: sum 1, spread 0 = finest only, spread 1 = coarsest only', () => {
    for (const n of [1, 3, 7, 8])
      for (const s of [0, 0.2, 0.5, 0.8, 1]) {
        const w = bloomLevelWeights(s, n);
        expect(w).toHaveLength(n);
        expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
        for (const x of w) expect(x).toBeGreaterThanOrEqual(0);
      }
    expect(bloomLevelWeights(0, 5)).toEqual([1, 0, 0, 0, 0]);
    expect(bloomLevelWeights(1, 5)).toEqual([0, 0, 0, 0, 1]);
    expect(bloomLevelWeights(0.5, 1)).toEqual([1]);
    // URP-like scatter 0.8, 7 levels
    const w = bloomLevelWeights(0.8, 7);
    expect(w[0]).toBeCloseTo(0.2, 12);
    expect(w[6]).toBeCloseTo(0.8 ** 6, 12);
    expect(bloomLevelWeights(NaN, 3)).toEqual([1, 0, 0]);
  });

  it('level weights: the mean level (spatial scale) grows monotonically with spread', () => {
    const mean = (w: number[]) => w.reduce((a, x, i) => a + x * i, 0);
    let prev = -1;
    for (let s = 0; s <= 1.0001; s += 0.05) {
      const m = mean(bloomLevelWeights(s, 7));
      expect(m).toBeGreaterThan(prev);
      prev = m;
    }
  });
});
