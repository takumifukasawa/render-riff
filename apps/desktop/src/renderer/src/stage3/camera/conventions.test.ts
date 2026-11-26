import { describe, expect, it } from 'vitest';
import {
  assertArkitConventions,
  ARKIT_EXPECTED,
  cameraToWorldFromArkit,
  inverseProjectionVec4,
  ndcToUv,
  perspectiveFov,
  projectionFromIntrinsics,
  unprojectCamera,
  uvToNdc,
  type Intrinsics,
} from './conventions';
import { invert, transform4, transformPoint } from './mat4';

const K: Intrinsics = {
  fx: 1450,
  fy: 1452,
  cx: 955,
  cy: 725,
  referenceWidth: 1920,
  referenceHeight: 1440,
};

/** Pinhole reference: camera-space point -> pixel (v down). */
function pixelOf(k: Intrinsics, p: [number, number, number]): [number, number] {
  return [k.fx * (p[0] / -p[2]) + k.cx, k.cy - k.fy * (p[1] / -p[2])];
}

function clip(m: Float64Array, p: [number, number, number]) {
  const [x, y, z, w] = transform4(m, [p[0], p[1], p[2], 1]);
  return { ndc: [x / w, y / w] as [number, number], depth: z / w, w };
}

describe('conventions', () => {
  it('accepts the ARKit conventions and rejects others', () => {
    expect(() => assertArkitConventions({ ...ARKIT_EXPECTED })).not.toThrow();
    expect(() => assertArkitConventions({ ...ARKIT_EXPECTED, up: '+Z' })).toThrow(/up/);
  });

  it('cameraToWorld is the column-major ARKit matrix unchanged (translation in m[12..14])', () => {
    // prettier-ignore
    const wire = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.3, 1.4, -2, 1];
    const m = cameraToWorldFromArkit(wire);
    expect(transformPoint(m, [0, 0, 0])).toEqual([0.3, 1.4, -2]);
    expect(() => cameraToWorldFromArkit(wire.slice(1))).toThrow();
    expect(() => cameraToWorldFromArkit([...wire.slice(0, 15), NaN])).toThrow();
  });

  it('a camera yawed +90 deg about Y (looking -X in ARKit) sees a world point on -X straight ahead', () => {
    const a = Math.PI / 2;
    // rotation about +Y by a, column-major: col0 = (cos,0,-sin), col2 = (sin,0,cos)
    // prettier-ignore
    const c2w = cameraToWorldFromArkit([
      Math.cos(a), 0, -Math.sin(a), 0,
      0, 1, 0, 0,
      Math.sin(a), 0, Math.cos(a), 0,
      0, 1.5, 0, 1,
    ]);
    // camera forward = -Z column = (-sin a, 0, -cos a) = (-1, 0, 0)
    const world: [number, number, number] = [-2, 1.5, 0];
    const cam = transformPoint(invert(c2w), world);
    expect(cam[0]).toBeCloseTo(0, 9);
    expect(cam[1]).toBeCloseTo(0, 9);
    expect(cam[2]).toBeCloseTo(-2, 9);
  });

  it('uv <-> ndc: top-left uv is NDC (-1, +1)', () => {
    expect(uvToNdc(0, 0)).toEqual([-1, 1]);
    expect(uvToNdc(1, 1)).toEqual([1, -1]);
    expect(ndcToUv(...uvToNdc(0.25, 0.7))).toEqual([0.25, 0.7]);
  });

  it('intrinsics projection puts camera points on their pinhole pixels, WebGPU depth 0..1', () => {
    const P = projectionFromIntrinsics(K, 0.1, 50);
    for (const p of [
      [0, 0, -1],
      [0.3, -0.2, -2],
      [-0.5, 0.4, -0.7],
    ] as [number, number, number][]) {
      const [px, py] = pixelOf(K, p);
      const c = clip(P, p);
      const want = uvToNdc(px / K.referenceWidth, py / K.referenceHeight);
      expect(c.ndc[0]).toBeCloseTo(want[0], 9);
      expect(c.ndc[1]).toBeCloseTo(want[1], 9);
      expect(c.w).toBeCloseTo(-p[2], 9);
    }
    expect(clip(P, [0, 0, -0.1]).depth).toBeCloseTo(0, 9);
    expect(clip(P, [0, 0, -50]).depth).toBeCloseTo(1, 9);
    // a point above the optical axis (+Y camera) is in the upper half of the image (v < cy)
    expect(pixelOf(K, [0, 0.1, -1])[1]).toBeLessThan(K.cy);
    expect(clip(P, [0, 0.1, -1]).ndc[1]).toBeGreaterThan(clip(P, [0, 0, -1]).ndc[1]);
  });

  it('Rcam4-style invProj unprojects a pixel back to the camera-space point', () => {
    const inv = inverseProjectionVec4(K);
    const p: [number, number, number] = [0.31, -0.22, -1.7];
    const [px, py] = pixelOf(K, p);
    const back = unprojectCamera(inv, px / K.referenceWidth, py / K.referenceHeight, 1.7);
    for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(p[i]!, 9);
  });

  it('symmetric perspective: FOV edge maps to NDC y = 1', () => {
    const P = perspectiveFov(40, 16 / 9, 0.1, 100);
    const y = Math.tan((20 * Math.PI) / 180);
    expect(clip(P, [0, y, -1]).ndc[1]).toBeCloseTo(1, 9);
    expect(clip(P, [(16 / 9) * y, 0, -1]).ndc[0]).toBeCloseTo(1, 9);
  });
});
