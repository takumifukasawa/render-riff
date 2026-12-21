import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GRADE_SETTINGS,
  caOffset,
  gradePointwise,
  gradeUniform,
  recolor,
  recolorGradient,
  vignetteFactor,
} from './grade-math';
import { luma } from './post-math';

const D = DEFAULT_GRADE_SETTINGS;
const A = [0, 0, 1] as const;
const B = [1, 0, 0] as const;
const C = [1, 1, 0] as const;

describe('grade math (T409)', () => {
  it('recolor gradient: dark at 0, mid at 0.5, light at 1, linear between', () => {
    expect(recolorGradient(0, A, B, C)).toEqual([0, 0, 1]);
    expect(recolorGradient(0.5, A, B, C)).toEqual([1, 0, 0]);
    expect(recolorGradient(1, A, B, C)).toEqual([1, 1, 0]);
    expect(recolorGradient(0.25, A, B, C)).toEqual([0.5, 0, 0.5]);
    expect(recolorGradient(2, A, B, C)).toEqual([1, 1, 0]);
  });

  it('recolor maps luminance and mixes by amount; off = untouched', () => {
    const s = { enabled: true, amount: 1, dark: A, mid: B, light: C };
    const grey = [0.5, 0.5, 0.5] as const;
    expect(recolor(grey, s)).toEqual(recolorGradient(luma(grey), A, B, C));
    const half = recolor(grey, { ...s, amount: 0.5 });
    const g = recolorGradient(luma(grey), A, B, C);
    expect(half[0]).toBeCloseTo(0.5 * 0.5 + 0.5 * g[0], 12);
    expect(recolor(grey, { ...s, enabled: false })).toEqual(grey);
  });

  it('vignette: 1 at the centre, darkest at the corners, intensity scales it', () => {
    expect(vignetteFactor([0.5, 0.5], 1, 0.6)).toBe(1);
    expect(vignetteFactor([0, 0], 1, 0.6)).toBeCloseTo(0, 12);
    expect(vignetteFactor([0, 0], 0.5, 0.6)).toBeCloseTo(0.5, 12);
    expect(vignetteFactor([0, 0], 0, 0.6)).toBe(1);
    // smoothness 0: only the very corner
    expect(vignetteFactor([0.5, 0.0], 1, 0)).toBe(1);
  });

  it('chromatic aberration offset: constant when radial 0, from the centre when 1', () => {
    expect(caOffset([0.1, 0.9], 0.01, 0)).toEqual([0.01, 0]);
    expect(caOffset([0.5, 0.5], 0.01, 1)).toEqual([0, 0]);
    const o = caOffset([1, 0.5], 0.02, 1);
    expect(o[0]).toBeCloseTo(0.02, 12);
    expect(o[1]).toBeCloseTo(0, 12);
  });

  it('pointwise stage: blackout fades to black, defaults leave the pixel alone', () => {
    const c = [0.2, 0.4, 0.6] as const;
    expect(gradePointwise(c, [0.3, 0.3], D)).toEqual(c);
    expect(gradePointwise(c, [0.3, 0.3], { ...D, blackout: 1 })).toEqual([0, 0, 0]);
    expect(gradePointwise(c, [0.3, 0.3], { ...D, blackout: 0.5 })).toEqual([0.1, 0.2, 0.3]);
  });

  it('uniform packing: the active size (T419R) sits in the last vec4; absent = 0 = whole texture', () => {
    expect([...gradeUniform(D, false).slice(20, 24)]).toEqual([0, 0, 0, 0]);
    expect([...gradeUniform(D, false, undefined, { width: 64, height: 36 }).slice(20, 24)]).toEqual(
      [64, 36, 0, 0],
    );
  });

  it('uniform packing: recolor amount is 0 when off, LUT strength 0 until a LUT is loaded', () => {
    const on = { ...D, recolor: { ...D.recolor, enabled: true, amount: 0.7 }, lutStrength: 0.4 };
    const u = gradeUniform(on, false);
    expect(u[0]).toBeCloseTo(0.7, 6);
    expect(u[6]).toBe(0);
    expect(gradeUniform(on, true)[6]).toBeCloseTo(0.4, 6);
    expect(gradeUniform(D, true)[0]).toBe(0);
    expect(Array.from(gradeUniform(D, false).slice(8, 11))).toEqual(
      [...D.recolor.dark].map((x) => Math.fround(x)),
    );
  });
});
