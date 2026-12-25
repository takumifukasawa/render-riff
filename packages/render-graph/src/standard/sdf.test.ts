import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SDF,
  marchSdf,
  packSdfMaterial,
  packSdfObject,
  SDF_MATERIAL_FLOATS,
  SDF_MAX_STEPS,
  SDF_OBJECT_FLOATS,
  sdfObjectsBounds,
  sdfProxyBounds,
  sdfProxyCubeVertices,
  sdfRayInterval,
  type SdfObjectInput,
} from './sdf';
import { invertMat4 } from './shadow-fit';

type Vec3 = [number, number, number];

/** Column-major TRS with a rotation about y. */
function trs(t: Vec3, yaw: number, s: Vec3): number[] {
  const c = Math.cos(yaw);
  const n = Math.sin(yaw);
  return [c * s[0], 0, -n * s[0], 0, 0, s[1], 0, 0, n * s[2], 0, c * s[2], 0, t[0], t[1], t[2], 1];
}

const sphere = (r: number) => (p: Vec3) => Math.hypot(...p) - r;

describe('sdf proxy cube', () => {
  it('has 36 vertices on the unit cube, every triangle counter-clockwise seen from outside', () => {
    const v = sdfProxyCubeVertices();
    expect(v.length).toBe(36 * 3);
    for (const x of v) expect(Math.abs(Math.abs(x) - 0.5)).toBeLessThan(1e-9);
    for (let t = 0; t < 12; t++) {
      const p = [0, 1, 2].map((k) => [
        v[t * 9 + k * 3]!,
        v[t * 9 + k * 3 + 1]!,
        v[t * 9 + k * 3 + 2]!,
      ]);
      const a = p[1]!.map((x, i) => x - p[0]![i]!);
      const b = p[2]!.map((x, i) => x - p[0]![i]!);
      const n = [
        a[1]! * b[2]! - a[2]! * b[1]!,
        a[2]! * b[0]! - a[0]! * b[2]!,
        a[0]! * b[1]! - a[1]! * b[0]!,
      ];
      const centre = [0, 1, 2].map((i) => (p[0]![i]! + p[1]![i]! + p[2]![i]!) / 3);
      // outward: the normal points the same way as the face centre from the cube centre
      expect(n[0]! * centre[0]! + n[1]! * centre[1]! + n[2]! * centre[2]!).toBeGreaterThan(0);
    }
  });
});

describe('sdf object records', () => {
  const obj: SdfObjectInput = {
    map: 'sphere.glsl',
    model: trs([1, 2, 3], 0.3, [2, 1, 1]),
    halfSize: [0.5, 0.25, 0.75],
    color: [0.2, 0.4, 0.6],
  };

  it('pack model, inverse, size (+ mirror sign), colour and the march settings', () => {
    const out = new Float32Array(SDF_OBJECT_FLOATS);
    expect(packSdfObject(out, 0, obj, { ...DEFAULT_SDF, maxSteps: 2000, earlyOut: false })).toBe(
      true,
    );
    const inv = invertMat4(obj.model);
    for (let i = 0; i < 16; i++) {
      expect(out[i]).toBeCloseTo(obj.model[i]!, 6);
      expect(out[16 + i]).toBeCloseTo(inv[i]!, 5);
    }
    expect([...out.slice(32, 36)]).toEqual([0.5, 0.25, 0.75, 1]);
    expect(out[40]).toBe(SDF_MAX_STEPS); // clamped
    expect(out[41]).toBeCloseTo(DEFAULT_SDF.epsilon, 9);
    expect(out[42]).toBe(0);
    // a mirrored model keeps the box and flags the winding
    const mirrored = { ...obj, model: trs([0, 0, 0], 0, [-1, 1, 1]) };
    expect(packSdfObject(out, 0, mirrored, DEFAULT_SDF)).toBe(true);
    expect(out[35]).toBe(-1);
    expect(out[42]).toBe(1);
  });

  it('pack the material record: the given one, else the colour with the built-in values', () => {
    const out = new Float32Array(SDF_MATERIAL_FLOATS * 2).fill(9);
    packSdfMaterial(out, SDF_MATERIAL_FLOATS, obj);
    expect(out[SDF_MATERIAL_FLOATS - 1]).toBe(9);
    const want = new Float32Array(SDF_MATERIAL_FLOATS);
    want.set([0.2, 0.4, 0.6, 1, 0, 0, 0, 0, 0.5]);
    expect(out.slice(SDF_MATERIAL_FLOATS)).toEqual(want);
    const material = Float32Array.from({ length: SDF_MATERIAL_FLOATS }, (_, i) => i + 1);
    packSdfMaterial(out, 0, { ...obj, material });
    expect(out.slice(0, SDF_MATERIAL_FLOATS)).toEqual(material);
  });

  it('refuse a singular model, a non-finite model and a non-positive size', () => {
    const out = new Float32Array(SDF_OBJECT_FLOATS);
    expect(
      packSdfObject(out, 0, { ...obj, model: trs([0, 0, 0], 0, [0, 1, 1]) }, DEFAULT_SDF),
    ).toBe(false);
    const nan = Array.from(obj.model);
    nan[13] = NaN;
    expect(packSdfObject(out, 0, { ...obj, model: nan }, DEFAULT_SDF)).toBe(false);
    expect(packSdfObject(out, 0, { ...obj, halfSize: [0.5, 0, 0.5] }, DEFAULT_SDF)).toBe(false);
  });
});

describe('sdf proxy bounds', () => {
  it('contain every transformed box corner and are tight for an axis-aligned box', () => {
    const m = trs([1, -2, 3], 0.7, [1.5, 2, 0.5]);
    const h: Vec3 = [0.4, 0.3, 0.2];
    const b = sdfProxyBounds(m, h);
    let tight = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const sx of [-1, 1])
      for (const sy of [-1, 1])
        for (const sz of [-1, 1]) {
          const p = [sx * h[0], sy * h[1], sz * h[2]];
          const w = [0, 1, 2].map(
            (k) => m[k]! * p[0]! + m[4 + k]! * p[1]! + m[8 + k]! * p[2]! + m[12 + k]!,
          );
          for (let k = 0; k < 3; k++) {
            expect(w[k]!).toBeGreaterThanOrEqual(b.min[k]! - 1e-9);
            expect(w[k]!).toBeLessThanOrEqual(b.max[k]! + 1e-9);
            tight = tight.map((v, i) =>
              i < 3 ? (i === k ? Math.min(v, w[k]!) : v) : i - 3 === k ? Math.max(v, w[k]!) : v,
            );
          }
        }
    // a rotation about y keeps y tight
    expect(b.min[1]).toBeCloseTo(tight[1]!, 9);
    expect(b.max[1]).toBeCloseTo(tight[4]!, 9);
    const axis = sdfProxyBounds(trs([0, 1, 0], 0, [2, 2, 2]), [0.5, 0.5, 0.5]);
    expect(axis).toEqual({ min: [-1, 0, -1], max: [1, 2, 1] });
  });

  it('union several objects; none = null', () => {
    const a: SdfObjectInput = {
      map: 'a',
      model: trs([0, 0, 0], 0, [1, 1, 1]),
      halfSize: [1, 1, 1],
      color: [1, 1, 1],
    };
    const b: SdfObjectInput = { ...a, model: trs([5, 0, 0], 0, [1, 1, 1]) };
    expect(sdfObjectsBounds([a, b])).toEqual({ min: [-1, -1, -1], max: [6, 1, 1] });
    expect(sdfObjectsBounds([])).toBeNull();
  });
});

describe('sdf march (CPU mirror of the template)', () => {
  it('hits a sphere at the analytic distance', () => {
    const ro: Vec3 = [0, 0, -3];
    const rd: Vec3 = [0, 0, 1];
    const iv = sdfRayInterval(ro, rd, [0.5, 0.5, 0.5], 100)!;
    expect(iv.enter).toBeCloseTo(2.5, 9);
    expect(iv.exit).toBeCloseTo(3.5, 9);
    const hit = marchSdf(sphere(0.5), ro, rd, iv, 64, 1e-5)!;
    expect(hit.t).toBeCloseTo(2.5, 4);
    // an oblique ray grazing past misses
    const off: Vec3 = [0.6, 0, -3];
    const iv2 = sdfRayInterval(off, rd, [0.7, 0.7, 0.7], 100)!;
    expect(marchSdf(sphere(0.5), off, rd, iv2, 64, 1e-5)).toBeNull();
  });

  it('a camera inside the box starts at t = 0', () => {
    const iv = sdfRayInterval([0.1, 0, 0], [1, 0, 0], [1, 1, 1], 100)!;
    expect(iv.enter).toBe(0);
    expect(iv.exit).toBeCloseTo(0.9, 9);
  });

  it('early-out: a real surface in front of the box entry empties the interval; behind the sphere it clips the march', () => {
    const ro: Vec3 = [0, 0, -3];
    const rd: Vec3 = [0, 0, 1];
    expect(sdfRayInterval(ro, rd, [0.5, 0.5, 0.5], 100, 2.0)).toBeNull();
    // real surface inside the box but in front of the sphere surface (2.5): the march stops there
    const box: Vec3 = [0.8, 0.8, 0.8];
    const clipped = sdfRayInterval(ro, rd, box, 100, 2.4)!;
    expect(marchSdf(sphere(0.5), ro, rd, clipped, 64, 1e-5)).toBeNull();
    const behind = sdfRayInterval(ro, rd, box, 100, 3.2)!;
    expect(marchSdf(sphere(0.5), ro, rd, behind, 64, 1e-5)!.t).toBeCloseTo(2.5, 4);
    // the box exit limits the march as well (beyond the far plane = nothing)
    expect(sdfRayInterval(ro, rd, box, 2.0)).toBeNull();
  });

  it('too few steps is a miss, not a wrong hit', () => {
    const ro: Vec3 = [0.49, 0, -3];
    const rd: Vec3 = [0, 0, 1];
    const iv = sdfRayInterval(ro, rd, [0.5, 0.5, 0.5], 100)!;
    expect(marchSdf(sphere(0.5), ro, rd, iv, 2, 1e-6)).toBeNull();
    expect(marchSdf(sphere(0.5), ro, rd, iv, 400, 1e-6)).not.toBeNull();
  });
});
