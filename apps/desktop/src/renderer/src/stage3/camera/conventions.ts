/**
 * The ONE place where ARKit conventions meet the renderer's (stage 3). Everything else in
 * stage3/** works in renderer space and never re-derives these rules.
 *
 * ARKit (wire, `meta.conventions`): right-handed, +Y up, metres, the camera looks down its -Z
 * (x right, y up in camera space), matrices column-major (m[col*4+row]), images top-left origin.
 *
 * Renderer (decided here):
 * - **World space = ARKit world space** (right-handed, +Y up, metres). No axis flip: depth points,
 *   particles and the 3D grid all live in the frame of `cameraToWorld`.
 * - **View space = ARKit camera space** (x right, y up, looks down -Z). view = inverse(cameraToWorld).
 * - **Clip space = WebGPU**: x right, y up, depth z/w in 0..1 (near -> 0, far -> 1), w = -z_view.
 *   NDC (-1, -1) is the bottom-left of the render target.
 * - **Image / texture uv**: origin top-left, v down (ARKit images and WebGPU textures agree), so
 *   ndc.x = 2u - 1, ndc.y = 1 - 2v.
 * - Intrinsics are in pixels of a referenceWidth x referenceHeight image (pixel centres at +0.5,
 *   uv = px / reference size). Pinhole: u_px = fx * x / -z + cx, v_px = cy - fy * y / -z.
 */
import type { FrameMeta } from '@render-riff/frame-format';
import { mat4, type Mat4 } from './mat4';

export const ARKIT_EXPECTED = {
  handedness: 'right',
  up: '+Y',
  cameraForward: '-Z',
  matrixOrder: 'column-major',
  depthUnit: 'meter',
  imageOrigin: 'top-left',
} as const;

/** Throws when a frame declares conventions other than the ones this module converts. */
export function assertArkitConventions(c: FrameMeta['conventions']): void {
  for (const [k, v] of Object.entries(ARKIT_EXPECTED)) {
    const got = (c as unknown as Record<string, unknown>)[k];
    if (got !== v) throw new Error(`unsupported frame convention ${k}=${String(got)} (want ${v})`);
  }
}

/** ARKit `camera.transform` (16 numbers, column-major) -> renderer cameraToWorld (identity map). */
export function cameraToWorldFromArkit(values: readonly number[]): Mat4 {
  if (values.length !== 16 || values.some((v) => !Number.isFinite(v))) {
    throw new Error('cameraToWorld must be 16 finite numbers');
  }
  return mat4(values);
}

export interface Intrinsics {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  referenceWidth: number;
  referenceHeight: number;
}

/** Image uv (top-left origin) -> NDC. */
export function uvToNdc(u: number, v: number): [number, number] {
  return [2 * u - 1, 1 - 2 * v];
}

/** NDC -> image uv (top-left origin). */
export function ndcToUv(x: number, y: number): [number, number] {
  return [(x + 1) / 2, (1 - y) / 2];
}

/**
 * Perspective projection of the capture camera (whole sensor image -> NDC -1..1), WebGPU depth
 * 0..1. Pixel (u_px, v_px) of the reference image lands at NDC uvToNdc(u_px / W, v_px / H).
 */
export function projectionFromIntrinsics(k: Intrinsics, near: number, far: number): Mat4 {
  if (!(near > 0 && far > near)) throw new Error(`bad near/far ${near}/${far}`);
  const W = k.referenceWidth;
  const H = k.referenceHeight;
  if (!(W > 0 && H > 0 && k.fx > 0 && k.fy > 0)) throw new Error('bad intrinsics');
  const a = far / (near - far);
  const b = (near * far) / (near - far);
  // x_ndc = (2fx/W) x/-z + (2cx/W - 1), y_ndc = (2fy/H) y/-z + (1 - 2cy/H); times w = -z
  // prettier-ignore
  return mat4([
    (2 * k.fx) / W, 0, 0, 0,
    0, (2 * k.fy) / H, 0, 0,
    1 - (2 * k.cx) / W, (2 * k.cy) / H - 1, a, -1,
    0, 0, b, 0,
  ]);
}

/** Symmetric perspective (free camera), vertical FOV in degrees, WebGPU depth 0..1. */
export function perspectiveFov(fovYDeg: number, aspect: number, near: number, far: number): Mat4 {
  if (!(near > 0 && far > near && aspect > 0)) throw new Error('bad perspective params');
  const f = 1 / Math.tan((fovYDeg * Math.PI) / 360);
  const a = far / (near - far);
  const b = (near * far) / (near - far);
  // prettier-ignore
  return mat4([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, a, -1,
    0, 0, b, 0,
  ]);
}

/**
 * Rcam4-style inverse projection of the capture camera as one float4, for unprojecting the depth
 * map (same aspect / uv as the reference image):
 *   s = (uv - 0.5) * 2            // uv top-left origin
 *   p.xy = s * invProj.xy + invProj.zw
 *   camera-space point = (p.x * d, p.y * d, -d)   // d = ARKit depth (metres along -Z)
 *   world = cameraToWorld * point
 * (Rcam4 writes `invView * (p * d)` with p.z = 1 in Unity's +Z-forward view; ours looks down -Z.)
 */
export function inverseProjectionVec4(k: Intrinsics): [number, number, number, number] {
  const W = k.referenceWidth;
  const H = k.referenceHeight;
  return [W / (2 * k.fx), -H / (2 * k.fy), (W / 2 - k.cx) / k.fx, (k.cy - H / 2) / k.fy];
}

/** Unproject depth-map uv + depth into capture camera space (reference math of the GPU path). */
export function unprojectCamera(
  invProj: readonly [number, number, number, number],
  u: number,
  v: number,
  depth: number,
): [number, number, number] {
  const sx = (u - 0.5) * 2;
  const sy = (v - 0.5) * 2;
  return [(sx * invProj[0] + invProj[2]) * depth, (sy * invProj[1] + invProj[3]) * depth, -depth];
}
