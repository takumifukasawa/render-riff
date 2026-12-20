import { describe, expect, it } from 'vitest';
import {
  linearToSrgb,
  SCENE_COLOR_FORMAT,
  SRGB_WGSL,
  srgbColorToLinear,
  srgbToLinear,
} from './color';

describe('sRGB transfer (IEC 61966-2-1)', () => {
  it('maps the end points and the linear segment', () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(1)).toBeCloseTo(1, 12);
    expect(srgbToLinear(0.04)).toBeCloseTo(0.04 / 12.92, 12);
    expect(linearToSrgb(0.002)).toBeCloseTo(0.002 * 12.92, 12);
    expect(linearToSrgb(1)).toBeCloseTo(1, 12);
  });

  it('matches known values (0.5 sRGB = 0.214 linear, 18% grey = 0.461 sRGB)', () => {
    expect(srgbToLinear(0.5)).toBeCloseTo(0.214041, 5);
    expect(linearToSrgb(0.18)).toBeCloseTo(0.461356, 5);
  });

  it('round-trips every 8-bit code exactly', () => {
    for (let i = 0; i <= 255; i++) {
      expect(Math.round(linearToSrgb(srgbToLinear(i / 255)) * 255)).toBe(i);
    }
  });

  it('is monotonic and continuous at the segment joins', () => {
    const t = 0.04045;
    expect(Math.abs(srgbToLinear(t - 1e-9) - srgbToLinear(t + 1e-9))).toBeLessThan(1e-6);
    const l = 0.0031308;
    expect(Math.abs(linearToSrgb(l - 1e-9) - linearToSrgb(l + 1e-9))).toBeLessThan(1e-6);
    let prev = -1;
    for (let i = 0; i <= 1000; i++) {
      const v = srgbToLinear(i / 1000);
      expect(v).toBeGreaterThan(prev);
      prev = v;
    }
  });

  it('srgbColorToLinear converts rgb and keeps alpha', () => {
    const c = srgbColorToLinear({ r: 0.5, g: 1, b: 0, a: 0.25 });
    expect(c.r).toBeCloseTo(0.214041, 5);
    expect(c.g).toBeCloseTo(1, 12);
    expect(c.b).toBe(0);
    expect(c.a).toBe(0.25);
  });

  it('the WGSL helpers use the same constants', () => {
    for (const k of ['0.04045', '12.92', '1.055', '2.4', '0.0031308'])
      expect(SRGB_WGSL).toContain(k);
    expect(SRGB_WGSL).toMatch(/fn srgbToLinear\(c: vec3f\) -> vec3f/);
    expect(SRGB_WGSL).toMatch(/fn linearToSrgb\(c: vec3f\) -> vec3f/);
  });

  it('the scene is rgba16float (decision 0011 #11)', () => {
    expect(SCENE_COLOR_FORMAT).toBe('rgba16float');
  });
});
