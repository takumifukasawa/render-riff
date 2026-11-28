import { describe, expect, it } from 'vitest';
import { cubeDir, DEFAULT_SKY, skyColor, skyCubeLevels } from './ambient';
import { createLightList, LIGHT_FLOATS, LIGHT_KIND_POINT, setLights } from './lights';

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
