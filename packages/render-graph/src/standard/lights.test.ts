import { describe, expect, it } from 'vitest';
import { cubeDir, DEFAULT_SKY, skyColor, skyCubeLevels } from './ambient';
import {
  createLightList,
  LIGHT_FLOATS,
  LIGHT_KIND_POINT,
  LIGHT_KIND_SPOT,
  setLights,
  spotConeFactor,
  spotConeScaleOffset,
} from './lights';

describe('light list (T414)', () => {
  it('packs colour x intensity, kind, unit direction, range, position; grows; bumps version', () => {
    const l = createLightList(1);
    setLights(l, [
      { kind: 'directional', color: [1, 0.5, 0], intensity: 2, direction: [0, 0, 3] },
      { kind: 'point', color: [1, 1, 1], intensity: 4, position: [1, 2, 3], range: 5 },
    ]);
    expect(l.count).toBe(2);
    expect(l.version).toBe(1);
    expect(Array.from(l.data.slice(0, 8))).toEqual([2, 1, 0, 0, 0, 0, 1, 0]);
    const p = Array.from(l.data.slice(LIGHT_FLOATS, LIGHT_FLOATS * 2));
    expect(p[3]).toBe(LIGHT_KIND_POINT);
    expect(p[7]).toBe(5);
    expect(p.slice(8, 11)).toEqual([1, 2, 3]);
  });

  it('T415: the first directional light with castShadows is the shadow light', () => {
    const l = createLightList();
    expect(l.shadow).toBe(-1);
    setLights(l, [
      { kind: 'point', color: [1, 1, 1], intensity: 1, castShadows: true },
      { kind: 'directional', color: [1, 1, 1], intensity: 1 },
      { kind: 'directional', color: [1, 1, 1], intensity: 1, castShadows: true },
      { kind: 'directional', color: [1, 1, 1], intensity: 1, castShadows: true },
    ]);
    expect(l.shadow).toBe(2);
    setLights(l, [{ kind: 'directional', color: [1, 1, 1], intensity: 1, castShadows: false }]);
    expect(l.shadow).toBe(-1);
  });

  it('replaces non-finite and negative values', () => {
    const l = createLightList();
    setLights(l, [{ kind: 'directional', color: [NaN, 1, -1], intensity: Infinity }]);
    expect(Array.from(l.data.slice(0, 4))).toEqual([0, 0, 0, 0]);
    setLights(l, [{ kind: 'directional', color: [1, 1, 1], intensity: -3 }]);
    expect(l.data[0]).toBe(0);
  });
});

describe('spot light (A402)', () => {
  it('packs kind, axis, position, range and the cone window', () => {
    const l = createLightList();
    setLights(l, [
      {
        kind: 'spot',
        color: [1, 1, 1],
        intensity: 2,
        direction: [0, 4, 0],
        position: [1, 2, 3],
        range: 7,
        innerAngle: 0.2,
        outerAngle: 0.5,
      },
    ]);
    const d = Array.from(l.data.slice(0, LIGHT_FLOATS));
    expect(d[3]).toBe(LIGHT_KIND_SPOT);
    expect(d.slice(4, 8)).toEqual([0, 1, 0, 7]);
    expect(d.slice(8, 11)).toEqual([1, 2, 3]);
    const [scale, offset] = spotConeScaleOffset(0.2, 0.5);
    expect(d[12]).toBeCloseTo(scale, 4);
    expect(d[13]).toBeCloseTo(offset, 4);
    expect(l.shadow).toBe(-1);
  });

  it('cone factor: 1 inside the inner angle, 0 outside the outer, smooth between', () => {
    const inner = 0.3;
    const outer = 0.6;
    expect(spotConeFactor(1, inner, outer)).toBe(1);
    expect(spotConeFactor(Math.cos(inner), inner, outer)).toBeCloseTo(1, 9);
    expect(spotConeFactor(Math.cos(outer), inner, outer)).toBeCloseTo(0, 9);
    expect(spotConeFactor(Math.cos(0.9), inner, outer)).toBe(0);
    const mid = spotConeFactor(Math.cos(0.45), inner, outer);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    // monotone in the angle
    expect(spotConeFactor(Math.cos(0.4), inner, outer)).toBeGreaterThan(mid);
    // inner == outer is a hard edge (no NaN)
    expect(Number.isFinite(spotConeFactor(Math.cos(0.5), 0.5, 0.5))).toBe(true);
  });

  it('clamps bad angles (outer < PI/2, inner <= outer)', () => {
    const l = createLightList();
    setLights(l, [{ kind: 'spot', color: [1, 1, 1], intensity: 1, innerAngle: 3, outerAngle: 9 }]);
    expect(Number.isFinite(l.data[12])).toBe(true);
    expect(Number.isFinite(l.data[13])).toBe(true);
  });
});

describe('cube-mip sky ambient (T414)', () => {
  it('cube faces point along their axes (WebGPU face order)', () => {
    const axes = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    axes.forEach((a, f) => {
      const d = cubeDir(f, 0, 0);
      for (let i = 0; i < 3; i++) expect(d[i]).toBeCloseTo(a[i]!, 9);
    });
  });

  it('sky gradient: zenith up, ground down, horizon at y = 0; mips keep the mean', () => {
    const close = (a: number[], b: readonly number[]) =>
      a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 9));
    close(skyColor(DEFAULT_SKY, [0, 1, 0]), DEFAULT_SKY.zenith);
    close(skyColor(DEFAULT_SKY, [0, -1, 0]), DEFAULT_SKY.ground);
    close(skyColor(DEFAULT_SKY, [1, 0, 0]), DEFAULT_SKY.horizon);
    const levels = skyCubeLevels(DEFAULT_SKY, 8);
    expect(levels[0]!.length).toBe(4); // 8, 4, 2, 1
    const mean = (a: Float32Array) => {
      let s = 0;
      for (let i = 0; i < a.length; i += 4) s += a[i]!;
      return s / (a.length / 4);
    };
    expect(mean(levels[2]![3]!)).toBeCloseTo(mean(levels[2]![0]!), 5);
  });
});
