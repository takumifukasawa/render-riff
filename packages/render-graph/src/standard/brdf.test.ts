import { describe, expect, it } from 'vitest';
import {
  BRDF_PI,
  BRDF_WGSL,
  DIELECTRIC_F0,
  dGgx,
  directRadiance,
  gSmithSchlick,
  pointFalloff,
  type Material,
  type Vec3,
} from './brdf';

const N: Vec3 = [0, 0, 1];
const white = (roughness: number, metallic = 0): Material => ({
  albedo: [1, 1, 1],
  roughness,
  metallic,
});
const dir = (theta: number, phi = 0): Vec3 => [
  Math.sin(theta) * Math.cos(phi),
  Math.sin(theta) * Math.sin(phi),
  Math.cos(theta),
];

/** Directional albedo: integral over the hemisphere of BRDF x cos, for view `v` (E = 1). */
function directionalAlbedo(m: Material, v: Vec3): number {
  const nt = 96;
  const np = 96;
  let sum = 0;
  for (let i = 0; i < nt; i++) {
    const t = ((i + 0.5) / nt) * (Math.PI / 2);
    for (let j = 0; j < np; j++) {
      const p = ((j + 0.5) / np) * 2 * Math.PI;
      const r = directRadiance(m, N, v, { l: dir(t, p), e: [1, 1, 1] });
      sum += r[1] * Math.sin(t) * (Math.PI / 2 / nt) * ((2 * Math.PI) / np);
    }
  }
  return sum;
}

describe('PBR-lite BRDF CPU reference (T414)', () => {
  it('no x PI: a white rough Lambert surface facing a light of intensity PI shows about 1', () => {
    const r = directRadiance({ albedo: [1, 1, 1], roughness: 1, metallic: 0 }, N, N, {
      l: N,
      e: [BRDF_PI, BRDF_PI, BRDF_PI],
    });
    // diffuse 1 + the 4 % dielectric specular of a rough lobe
    expect(r[0]).toBeGreaterThan(1);
    expect(r[0]).toBeLessThan(1.1);
  });

  it('light behind the surface gives nothing; colour scales linearly', () => {
    expect(directRadiance(white(0.5), N, N, { l: [0, 0, -1], e: [1, 1, 1] })).toEqual([0, 0, 0]);
    const a = directRadiance(white(0.5), N, dir(0.3), { l: dir(0.6, 1), e: [1, 0.5, 0] });
    expect(a[1]).toBeCloseTo(a[0] * 0.5, 9);
    expect(a[2]).toBe(0);
  });

  it('is reciprocal (swap light and view)', () => {
    const m: Material = { albedo: [0.8, 0.3, 0.2], roughness: 0.4, metallic: 0.3 };
    const a = dir(0.4, 0.2);
    const b = dir(1.1, 2.5);
    const ab = directRadiance(m, N, a, { l: b, e: [1, 1, 1] });
    const ba = directRadiance(m, N, b, { l: a, e: [1, 1, 1] });
    // radiance / NL is the BRDF; it must be symmetric
    const nlA = a[2];
    const nlB = b[2];
    for (let i = 0; i < 3; i++) expect(ab[i]! / nlB).toBeCloseTo(ba[i]! / nlA, 9);
  });

  // Lambert + specular are summed without energy compensation (PaleGL's model, a known limit:
  // decision 0012 "not energy-conserving"): a white dielectric may exceed 1 by a few percent.
  it('reflects at most a few percent more than it receives (white material)', () => {
    for (const r of [0.05, 0.2, 0.5, 1]) {
      for (const metallic of [0, 1]) {
        for (const t of [0, 0.7, 1.3]) {
          const alb = directionalAlbedo(white(r, metallic), dir(t));
          expect(alb).toBeLessThanOrEqual(metallic ? 1.0 : 1.06);
          // (a very sharp lobe is undersampled by the grid: lower bound for wider lobes only)
          if (r >= 0.2) expect(alb).toBeGreaterThan(0.2);
        }
      }
    }
  });

  it('metallic removes the diffuse term and tints the specular', () => {
    const m: Material = { albedo: [1, 0, 0], roughness: 0.3, metallic: 1 };
    // off the mirror direction a metal is darker than a dielectric of the same colour
    const off = directRadiance(m, N, dir(0.9, 0), { l: dir(0.2, Math.PI / 2), e: [1, 1, 1] });
    // green only through the Schlick grazing term (f0.g = 0), red through f0 = 1
    expect(off[1]).toBeLessThan(off[0] * 0.01);
    expect(off[0]).toBeGreaterThan(0);
    // the mirror highlight of a smooth surface exceeds the rough one
    const v = dir(0.5, 0);
    const l = dir(0.5, Math.PI);
    const smooth = directRadiance({ ...m, roughness: 0.1 }, N, v, { l, e: [1, 1, 1] });
    const rough = directRadiance({ ...m, roughness: 0.8 }, N, v, { l, e: [1, 1, 1] });
    expect(smooth[0]).toBeGreaterThan(rough[0] * 5);
  });

  it('GGX D integrates to 1 over projected microfacet area; Smith k uses (r + 1)^2 / 8', () => {
    for (const a of [0.1, 0.4, 1]) {
      let s = 0;
      const n = 4000;
      for (let i = 0; i < n; i++) {
        const t = ((i + 0.5) / n) * (Math.PI / 2);
        s += dGgx(a, Math.cos(t)) * Math.cos(t) * Math.sin(t) * (Math.PI / 2 / n) * 2 * Math.PI;
      }
      expect(s).toBeCloseTo(1, 2);
    }
    // k = 1/8 at roughness 0: G1(0.5) = 0.5 / (0.5 * 7/8 + 1/8)
    expect(gSmithSchlick(0, 0.5, 1)).toBeCloseTo(0.5 / (0.5 * 0.875 + 0.125), 9);
    expect(gSmithSchlick(1, 1, 1)).toBeCloseTo(1, 9);
  });

  it('point falloff: inverse square inside the range, zero at the range', () => {
    expect(pointFalloff(2, 0)).toBeCloseTo(0.25, 9);
    expect(pointFalloff(1, 10)).toBeCloseTo(1 * (1 - 1e-4) ** 2, 6);
    expect(pointFalloff(10, 10)).toBe(0);
  });

  it('the WGSL uses the same constants', () => {
    expect(BRDF_WGSL).toContain(`BRDF_DIELECTRIC_F0: f32 = ${DIELECTRIC_F0}`);
    expect(BRDF_WGSL).toContain('(roughness + 1.0) * (roughness + 1.0) / 8.0');
    expect(BRDF_WGSL).not.toMatch(/\*\s*BRDF_PI\b/);
  });
});
