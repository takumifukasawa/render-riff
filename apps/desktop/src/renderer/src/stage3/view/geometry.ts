/**
 * CPU line geometry for the stage-3 camera check: world axes, a ground grid (y = 0, ARKit world)
 * and a frustum gizmo of the capture camera. Vertices are [x, y, z, r, g, b, a] (7 floats).
 */
import { inverseProjectionVec4, unprojectCamera, type Intrinsics } from '../camera/conventions';
import { transformPoint, type Mat4 } from '../camera/mat4';

export const LINE_VERTEX_FLOATS = 7;
type Rgba = readonly [number, number, number, number];
export type LineBuilder = {
  data: number[];
};

export function createLineBuilder(): LineBuilder {
  const self: LineBuilder = {
    data: [],
  };
  return self;
}

export function lineLineBuilder(
  self: LineBuilder,
  a: readonly number[],
  b: readonly number[],
  c: Rgba,
  c2: Rgba = c,
): LineBuilder {
  self.data.push(a[0]!, a[1]!, a[2]!, ...c, b[0]!, b[1]!, b[2]!, ...c2);
  return self;
}

export function vertexCountLineBuilder(self: LineBuilder): number {
  return self.data.length / LINE_VERTEX_FLOATS;
}

export function toFloat32LineBuilder(self: LineBuilder): Float32Array<ArrayBuffer> {
  return new Float32Array(self.data);
}

export function addAxes(b: LineBuilder, length = 1): void {
  lineLineBuilder(b, [0, 0, 0], [length, 0, 0], [1, 0.25, 0.25, 1]);
  lineLineBuilder(b, [0, 0, 0], [0, length, 0], [0.3, 1, 0.3, 1]);
  lineLineBuilder(b, [0, 0, 0], [0, 0, length], [0.35, 0.55, 1, 1]);
}

/**
 * Square grid on y = 0, centred on the origin; `model` (SC02: the grid entity's world matrix)
 * places it, default = world.
 */
export function addGrid(
  b: LineBuilder,
  halfExtent = 5,
  step = 0.5,
  model?: ArrayLike<number>,
): void {
  const n = Math.round(halfExtent / step);
  // column-major affine transform of (x, 0, z)
  const m = model;
  const p = (x: number, z: number): number[] =>
    m ? [0, 1, 2].map((r) => m[r]! * x + m[8 + r]! * z + m[12 + r]!) : [x, 0, z];
  for (let i = -n; i <= n; i++) {
    const t = i * step;
    const major = i % 2 === 0;
    const c: Rgba = major ? [0.45, 0.45, 0.5, 0.6] : [0.3, 0.3, 0.35, 0.35];
    lineLineBuilder(b, p(t, -halfExtent), p(t, halfExtent), c);
    lineLineBuilder(b, p(-halfExtent, t), p(halfExtent, t), c);
  }
}

/**
 * Capture-camera frustum: apex at the camera, image rectangle at `depth` metres, plus a small
 * triangle on the image's top edge (shows which way is up in the sensor image).
 */
export function frustumCorners(
  cameraToWorld: Mat4,
  k: Intrinsics,
  depth: number,
): { apex: [number, number, number]; corners: [number, number, number][] } {
  const inv = inverseProjectionVec4(k);
  const uv: [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  return {
    apex: transformPoint(cameraToWorld, [0, 0, 0]),
    corners: uv.map(([u, v]) => transformPoint(cameraToWorld, unprojectCamera(inv, u, v, depth))),
  };
}

export function addFrustum(
  b: LineBuilder,
  cameraToWorld: Mat4,
  k: Intrinsics,
  alpha: number,
  depth = 0.35,
): void {
  if (alpha <= 0.001) return;
  const c: Rgba = [1, 0.85, 0.2, alpha];
  const { apex, corners } = frustumCorners(cameraToWorld, k, depth);
  for (let i = 0; i < 4; i++) {
    lineLineBuilder(b, apex, corners[i]!, c);
    lineLineBuilder(b, corners[i]!, corners[(i + 1) % 4]!, c);
  }
  const inv = inverseProjectionVec4(k);
  const tip = transformPoint(cameraToWorld, unprojectCamera(inv, 0.5, -0.15, depth));
  const l = transformPoint(cameraToWorld, unprojectCamera(inv, 0.4, 0, depth));
  const r = transformPoint(cameraToWorld, unprojectCamera(inv, 0.6, 0, depth));
  lineLineBuilder(b, l, tip, c);
  lineLineBuilder(b, tip, r, c);
}
