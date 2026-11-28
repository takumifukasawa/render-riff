import { describe, expect, it } from 'vitest';
import {
  aabbCorners,
  fitDirectionalShadow,
  frustumCorners,
  invertMat4,
  lightBasis,
  mulMat4,
  rayHitsBox,
  shadowedByBoxes,
  shadowMaskIoU,
  transformPoint4,
  type ShadowFitInput,
} from './shadow-fit';
import type { Vec3 } from './brdf';

/** WebGPU perspective (depth 0..1), column-major. */
function perspective(fovY: number, aspect: number, near: number, far: number): Float64Array {
  const f = 1 / Math.tan(fovY / 2);
  // prettier-ignore
  return new Float64Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far / (near - far), -1,
    0, 0, (near * far) / (near - far), 0,
  ]);
}

/** Camera-to-world from a position and a yaw (radians, about +Y; yaw 0 looks along -Z). */
function cameraToWorld(eye: Vec3, yaw: number, pitch = 0): Float64Array {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  // x = right, y = up, z = back
  const x: Vec3 = [cy, 0, -sy];
  const z: Vec3 = [sy * cp, -sp, cy * cp];
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  // prettier-ignore
  return new Float64Array([...x, 0, ...y, 0, ...z, 0, ...eye, 1]);
}

const PROJ = perspective(1.0, 16 / 9, 0.05, 100);
const TO_LIGHT: Vec3 = [0.4, 0.8, 0.3];

function input(eye: Vec3, yaw = 0, extra: Partial<ShadowFitInput> = {}): ShadowFitInput {
  const view = invertMat4(cameraToWorld(eye, yaw, -0.2));
  return {
    toLight: TO_LIGHT,
    viewProj: mulMat4(PROJ, view),
    proj: PROJ,
    near: 0.05,
    distance: 12,
    resolution: 2048,
    ...extra,
  };
}

const inBox = (p: readonly number[], eps = 1e-6) =>
  p[0]! >= -1 - eps &&
  p[0]! <= 1 + eps &&
  p[1]! >= -1 - eps &&
  p[1]! <= 1 + eps &&
  p[2]! >= -eps &&
  p[2]! <= 1 + eps;

describe('directional shadow fit (T415)', () => {
  it('light basis is orthonormal, z along the light travel, depends on L only', () => {
    const b = lightBasis(TO_LIGHT);
    const d = (a: Vec3, c: Vec3) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
    expect(d(b.x, b.y)).toBeCloseTo(0, 12);
    expect(d(b.x, b.z)).toBeCloseTo(0, 12);
    expect(d(b.y, b.z)).toBeCloseTo(0, 12);
    const l = Math.hypot(...TO_LIGHT);
    expect(d(b.z, TO_LIGHT) / l).toBeCloseTo(-1, 12);
    // straight down: still a basis
    const v = lightBasis([0, 1, 0]);
    expect(Math.hypot(...v.x)).toBeCloseTo(1, 12);
  });

  it('the frustum slice fits inside the shadow clip box', () => {
    const i = input([1, 1.5, 2], 0.3);
    const fit = fitDirectionalShadow(i);
    expect(fit.source).toBe('frustum');
    for (const c of frustumCorners(i.viewProj, i.proj, i.near, i.distance))
      expect(inBox(transformPoint4(fit.viewProj, c))).toBe(true);
    // texel = map width / resolution
    expect(fit.texelWorld).toBeCloseTo((2 * fit.radius) / 2048, 12);
  });

  it('small bounded casters win and get the whole map; their depth range is kept', () => {
    const casters = { min: [-1, 0, -1] as Vec3, max: [1, 1.2, 1] as Vec3 };
    const fit = fitDirectionalShadow(input([0, 1.6, 4], 0, { casters }));
    expect(fit.source).toBe('casters');
    for (const c of aabbCorners(casters))
      expect(inBox(transformPoint4(fit.viewProj, c))).toBe(true);
    expect(fit.radius).toBeLessThan(2);
    // unbounded casters (GPU particles) keep the frustum fit
    expect(fitDirectionalShadow(input([0, 1.6, 4], 0, { casters, unbounded: true })).source).toBe(
      'frustum',
    );
  });

  it('casters outside the frustum sphere but toward the light stay inside the depth range', () => {
    const lb = lightBasis(TO_LIGHT);
    // a caster 30 m toward the light from the camera's view
    const far: Vec3 = [TO_LIGHT[0] * 40, TO_LIGHT[1] * 40, TO_LIGHT[2] * 40];
    const casters = { min: [-1, 0, -1] as Vec3, max: far };
    const fit = fitDirectionalShadow(input([0, 1.6, 4], 0, { casters }));
    expect(fit.source).toBe('frustum');
    const z = transformPoint4(fit.viewProj, far)[2];
    expect(z).toBeGreaterThanOrEqual(0);
    expect(lb.z[1]).toBeLessThan(0);
  });

  it('turning the camera never resizes the map (radius depends on the frustum shape only)', () => {
    const r0 = fitDirectionalShadow(input([0, 1.6, 4], 0)).radius;
    for (const yaw of [0.1, 0.7, 2, -1.3])
      expect(fitDirectionalShadow(input([3, 1, -2], yaw)).radius).toBe(r0);
  });

  it('texel snapping: sub-texel camera moves shift the map by whole texels only', () => {
    const base = fitDirectionalShadow(input([0, 1.6, 4], 0));
    const texelOffset = (f: ReturnType<typeof fitDirectionalShadow>) =>
      [0, 1].map((k) => (-f.proj[12 + k]! * 2048) / 2);
    let shifts = 0;
    for (let s = 1; s <= 40; s++) {
      const d = s * 0.0007; // well under a texel per step (texel ~ 0.01 m here)
      const f = fitDirectionalShadow(input([d, 1.6 + d * 0.5, 4 - d], 0));
      expect(f.radius).toBe(base.radius);
      for (const o of texelOffset(f)) expect(Math.abs(o - Math.round(o))).toBeLessThan(1e-6);
      // a fixed world point lands on the same sub-texel position in every fit
      const p: Vec3 = [0.123, 0.456, 0.789];
      const a = transformPoint4(base.viewProj, p);
      const b = transformPoint4(f.viewProj, p);
      for (const k of [0, 1]) {
        const dt = ((b[k]! - a[k]!) * 2048) / 2;
        expect(Math.abs(dt - Math.round(dt))).toBeLessThan(1e-6);
        if (Math.round(dt) !== 0) shifts++;
      }
    }
    expect(shifts).toBeGreaterThan(0); // the moves did cross texels
  });
});

describe('CPU shadow reference (T415, A4)', () => {
  const cube = (t: Vec3, s: Vec3): Float64Array =>
    // prettier-ignore
    new Float64Array([s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, t[0], t[1], t[2], 1]);

  it('ray vs oriented box', () => {
    const b = cube([0, 1, 0], [1, 1, 1]);
    expect(rayHitsBox([0, -1, 0], [0, 1, 0], b)).toBe(true);
    expect(rayHitsBox([2, -1, 0], [0, 1, 0], b)).toBe(false);
    expect(rayHitsBox([0, 3, 0], [0, 1, 0], b)).toBe(false); // behind the origin
    // rotated 45 degrees about Y: corner reaches x = 0.707
    const c = Math.SQRT1_2;
    const r = new Float64Array([c, 0, -c, 0, 0, 1, 0, 0, c, 0, c, 0, 0, 1, 0, 1]);
    expect(rayHitsBox([0.65, -1, 0], [0, 1, 0], r)).toBe(true);
    expect(rayHitsBox([0.65, -1, 0], [0, 1, 0], b)).toBe(false);
  });

  it('a cube over a plane: the footprint is shadowed, faces toward the light are not', () => {
    const ground = cube([0, -0.05, 0], [10, 0.1, 10]);
    const box = cube([0, 2, 0], [1, 1, 1]); // 1.5 m above the ground
    const boxes = [ground, box];
    const up: Vec3 = [0, 1, 0];
    // straight overhead light: the 1 x 1 footprint
    expect(shadowedByBoxes([0, 0, 0], up, up, boxes)).toBe(true);
    expect(shadowedByBoxes([0.45, 0, -0.45], up, up, boxes)).toBe(true);
    expect(shadowedByBoxes([0.55, 0, 0], up, up, boxes)).toBe(false);
    // oblique light: the shadow moves away from the light by height x tan
    const l: Vec3 = [1, 1, 0];
    expect(shadowedByBoxes([0, 0, 0], up, l, boxes)).toBe(false);
    expect(shadowedByBoxes([-2, 0, 0], up, l, boxes)).toBe(true);
    expect(shadowedByBoxes([-2, 0, 0.45], up, l, boxes)).toBe(true);
    expect(shadowedByBoxes([-2, 0, 0.55], up, l, boxes)).toBe(false);
    // the cube's top face sees the light; its side away from the light gets no direct light
    expect(shadowedByBoxes([0, 2.5, 0], up, l, boxes)).toBe(false);
    expect(shadowedByBoxes([-0.5, 2, 0], [-1, 0, 0], l, boxes)).toBe(false);
  });

  it('mask IoU excludes the reference edge band and the image border', () => {
    const w = 20;
    const h = 20;
    const ref = new Uint8Array(w * h);
    for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) ref[y * w + x] = 1;
    // the test mask is one pixel larger all round: inside the 2 px band, so IoU stays 1
    const t = new Uint8Array(w * h);
    for (let y = 4; y < 16; y++) for (let x = 4; x < 16; x++) t[y * w + x] = 1;
    expect(shadowMaskIoU(t, ref, w, h, 2).iou).toBe(1);
    expect(shadowMaskIoU(t, ref, w, h, 0).iou).toBeCloseTo(100 / 144, 6);
    // an empty test mask: IoU 0
    expect(shadowMaskIoU(new Uint8Array(w * h), ref, w, h, 2).iou).toBe(0);
    // both empty: 1
    expect(shadowMaskIoU(new Uint8Array(w * h), new Uint8Array(w * h), w, h).iou).toBe(1);
    // invalid pixels are skipped
    const valid = new Uint8Array(w * h);
    expect(shadowMaskIoU(t, ref, w, h, 2, valid).compared).toBe(0);
  });
});
