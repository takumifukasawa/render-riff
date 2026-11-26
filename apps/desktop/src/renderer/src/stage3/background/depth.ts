/**
 * Background depth: LiDAR metres -> WebGPU depth (0..1) of OUR projection, and the missing-depth
 * rule. Mirrors the WGSL in background/shaders.ts (keep both in step; depth.test.ts pins the math).
 *
 * ARKit depth `d` is the distance along the camera's -Z (z-depth, not radial), so the view-space
 * point has z = -d. Every stage-3 projection (conventions.ts) is a perspective whose z and w rows
 * are untouched by the 16:9 fit and the orientation (they only act on x / y), so:
 *
 *   clip.z = P[10] * z + P[14]         (column-major m[col * 4 + row]; WGSL proj[2].z, proj[3].z)
 *   clip.w = P[11] * z + P[15]         (WGSL proj[2].w, proj[3].w; = d for our projections)
 *   depth  = clip.z / clip.w           (near -> 0, far -> 1)
 *
 * which for `projectionFromIntrinsics` is `far * (d - near) / ((far - near) * d)`. This replaces
 * Rcam4's Unity form `(1/d - zbuf.w) / zbuf.z` (reversed-Z, D3D conventions); do not copy it.
 */
import type { Mat4 } from '../camera/mat4';

/** WebGPU depth (0..1 before clamping) of a point `d` metres in front of the camera. */
export function metricToClipDepth(proj: Mat4, d: number): number {
  const z = -d;
  const cz = proj[10]! * z + proj[14]!;
  const cw = proj[11]! * z + proj[15]!;
  return cz / cw;
}

/** Inverse of metricToClipDepth (view-space distance along -Z for a depth-buffer value). */
export function clipDepthToMetric(proj: Mat4, depth: number): number {
  // depth * (P11 z + P15) = P10 z + P14  ->  z = (P14 - depth P15) / (depth P11 - P10)
  const z = (proj[14]! - depth * proj[15]!) / (depth * proj[11]! - proj[10]!);
  return -z;
}

/** Depth-buffer value that never occludes anything (= the clear value). */
export const FAR_DEPTH = 1;

/**
 * ARConfidenceLevel threshold: 0 = accept everything, 1 = medium+, 2 = high only. Pixels below it
 * are treated as missing.
 */
export type MinConfidence = 0 | 1 | 2;

/** True when a LiDAR sample can be used as an occluder (finite, > 0, confident enough). */
export function isUsableDepth(d: number, confidence: number, minConfidence: number): boolean {
  return Number.isFinite(d) && d > 0 && confidence >= minConfidence;
}

export interface BackgroundDepthInput {
  /** Current camera projection (phone mode: the capture projection with fit + orientation). */
  proj: Mat4;
  /** LiDAR sample, metres along -Z (0 / NaN / inf = missing). */
  depth: number;
  /** ARConfidenceLevel of the sample (2 when the frame has no confidence section). */
  confidence: number;
  minConfidence: number;
  /** CameraFrame.firstPersonWeight (eased, 1 = phone). */
  firstPersonWeight: number;
  /**
   * Below this weight the background is drawn (fading) but writes FAR: away from the phone pose
   * a flat full-screen image has no meaningful per-pixel depth for the current camera.
   */
  depthMinWeight: number;
}

/**
 * The value the background pass writes to the depth buffer. Missing / low-confidence samples, and
 * every pixel while the view is not first person, are FAR (no occlusion), per spec.
 * Samples nearer than the near plane clamp to 0 (they still occlude), farther than far clamp to 1.
 */
export function backgroundDepth(i: BackgroundDepthInput): number {
  if (!(i.firstPersonWeight >= i.depthMinWeight)) return FAR_DEPTH;
  if (!isUsableDepth(i.depth, i.confidence, i.minConfidence)) return FAR_DEPTH;
  const z = metricToClipDepth(i.proj, i.depth);
  return Math.min(1, Math.max(0, z));
}

/**
 * Nearest texel of a depth-resolution map (256x192 depth / confidence) for a sensor uv, as the
 * WGSL does with textureLoad. Nearest, not bilinear: r32float is not filterable without the
 * `float32-filterable` feature, and bilinear depth across a silhouette invents surfaces between
 * the hand and the wall (and blends valid samples with 0 = missing), which shows up as halos.
 */
export function nearestTexel(u: number, v: number, w: number, h: number): [number, number] {
  const x = Math.min(w - 1, Math.max(0, Math.floor(u * w)));
  const y = Math.min(h - 1, Math.max(0, Math.floor(v * h)));
  return [x, y];
}
