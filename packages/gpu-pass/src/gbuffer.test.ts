import { describe, expect, it } from 'vitest';
import {
  GBUFFER_BYTES_PER_PIXEL,
  GBUFFER_FORMATS,
  GBUFFER_NAMES,
  GBUFFER_WGSL,
  gbufferColorTargets,
  octDecode,
  octEncode,
} from './gbuffer';

const bytes: Record<string, number> = { 'rgba8unorm-srgb': 4, rgba16float: 8, rg16float: 4 };

describe('G-buffer contract (T414)', () => {
  it('declares 16 B per pixel beyond scene, in location order', () => {
    expect(GBUFFER_NAMES.reduce((s, n) => s + bytes[GBUFFER_FORMATS[n]]!, 0)).toBe(
      GBUFFER_BYTES_PER_PIXEL,
    );
    expect(gbufferColorTargets('rgba16float').map((t) => t.format)).toEqual([
      'rgba16float',
      'rgba8unorm-srgb',
      'rgba16float',
      'rg16float',
    ]);
    // the WGSL output struct uses the same locations
    expect([...GBUFFER_WGSL.matchAll(/@location\((\d)\)/g)].map((m) => Number(m[1]))).toEqual([
      0, 1, 2, 3,
    ]);
  });

  it('octahedral encoding round-trips unit normals (both hemispheres, axes)', () => {
    const dirs: [number, number, number][] = [
      [0, 0, 1],
      [0, 0, -1],
      [1, 0, 0],
      [0, -1, 0],
      [0.3, -0.5, 0.81],
      [-0.7, 0.1, -0.7],
      [0.577, 0.577, -0.577],
    ];
    for (const d of dirs) {
      const l = Math.hypot(...d);
      const n = d.map((v) => v / l) as [number, number, number];
      const e = octEncode(n);
      expect(Math.abs(e[0]) + Math.abs(e[1])).toBeLessThanOrEqual(1 + 1e-9 + (n[2] < 0 ? 1 : 0));
      const r = octDecode(e);
      for (let i = 0; i < 3; i++) expect(r[i]).toBeCloseTo(n[i]!, 9);
    }
  });

  it('octahedral encoding survives half-float storage within 0.1 degree', () => {
    const f16 = (v: number) => {
      const a = new Float32Array([v]);
      // round to 11 significant bits like a half float
      const e = Math.floor(Math.log2(Math.abs(a[0]!) || 1));
      const q = 2 ** (e - 10);
      return Math.round(v / q) * q;
    };
    let worst = 0;
    for (let i = 0; i < 500; i++) {
      const z = -1 + (2 * i) / 499;
      const phi = i * 2.399963;
      const r = Math.sqrt(1 - z * z);
      const n: [number, number, number] = [r * Math.cos(phi), r * Math.sin(phi), z];
      const e = octEncode(n);
      const d = octDecode([f16(e[0]), f16(e[1])]);
      const c = Math.min(1, n[0] * d[0] + n[1] * d[1] + n[2] * d[2]);
      worst = Math.max(worst, (Math.acos(c) * 180) / Math.PI);
    }
    expect(worst).toBeLessThan(0.1);
  });
});
