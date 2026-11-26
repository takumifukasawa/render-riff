/**
 * First-person projection for the output target: the capture camera's projection (conventions.ts),
 * then the capture orientation (portrait captures), then the fit of that image into the output
 * aspect (16:9 by default; crop-fill or letterbox, with an offset along the cropped axis).
 *
 *   clip_out = Fit * Orient * P_sensor * view
 *
 * The background pass samples the RGB with the inverse chain (output NDC -> display NDC -> display
 * uv -> sensor uv), so a world point and the pixel it was seen at always land on the same output
 * pixel (projection.test.ts "background and projection agree").
 */
import { ndcToUv, projectionFromIntrinsics, type Intrinsics } from './conventions';
import { mat4, multiply, type Mat4 } from './mat4';

export const OUTPUT_ASPECT_16_9 = 16 / 9;

export type FitMode = 'crop' | 'letterbox';

/**
 * Display uv -> sensor uv, affine: su = a*u + b*v + c, sv = d*u + e*v + f (uv top-left origin).
 * Row-major 2x3. Identity for sensor-native (landscape) captures. Same shape as T301's
 * `orientationUvTransform(meta)` (apps/desktop/src/shared/orientation.ts), which the view passes
 * through `Stage3ViewOptions.uvTransformFor`; nothing downstream changes.
 */
export type UvAffine = readonly [number, number, number, number, number, number];

export const UV_IDENTITY: UvAffine = [1, 0, 0, 0, 1, 0];

export function applyUvAffine(t: UvAffine, u: number, v: number): [number, number] {
  return [t[0] * u + t[1] * v + t[2], t[3] * u + t[4] * v + t[5]];
}

/** True when the transform swaps the image axes (a quarter turn): the display aspect is 1/sensor. */
export function swapsAxes(t: UvAffine): boolean {
  return Math.abs(t[1]) > Math.abs(t[0]);
}

export interface FitParams {
  mode: FitMode;
  /** Output width / height. */
  outputAspect: number;
  /**
   * Offset along the cropped axis, -1..1 (0 = centred). +1 shows the positive-NDC edge
   * (top for a vertical crop, right for a horizontal one). Ignored by letterbox.
   */
  offset?: number;
}

/** NDC scale/offset: ndc_out = ndc_display * scale + translate. */
export interface Fit {
  scale: [number, number];
  translate: [number, number];
}

export function computeFit(displayAspect: number, p: FitParams): Fit {
  if (!(displayAspect > 0 && p.outputAspect > 0)) throw new Error('bad aspect');
  const r = p.outputAspect / displayAspect;
  let scale: [number, number];
  if (p.mode === 'crop') scale = r >= 1 ? [1, r] : [1 / r, 1];
  else scale = r >= 1 ? [1 / r, 1] : [1, r];
  const o = Math.max(-1, Math.min(1, p.offset ?? 0));
  const translate: [number, number] = [0, 0];
  if (p.mode === 'crop') {
    if (scale[1] > 1) translate[1] = o * (1 - scale[1]) + 0; // + 0: no -0
    if (scale[0] > 1) translate[0] = o * (1 - scale[0]) + 0;
  }
  return { scale, translate };
}

/** 4x4 acting on clip space: x' = sx*x + tx*w, y' = sy*y + ty*w. */
export function fitMatrix(f: Fit): Mat4 {
  // prettier-ignore
  return mat4([
    f.scale[0], 0, 0, 0,
    0, f.scale[1], 0, 0,
    0, 0, 1, 0,
    f.translate[0], f.translate[1], 0, 1,
  ]);
}

/** Display NDC -> sensor NDC (2D affine as a 3x3, row-major [m00 m01 m02; m10 m11 m12]). */
function ndcAffineFromUv(t: UvAffine): [number, number, number, number, number, number] {
  // display ndc (x,y) -> display uv: u = (x+1)/2, v = (1-y)/2
  // sensor uv -> sensor ndc: X = 2su - 1, Y = 1 - 2sv
  const [a, b, c, d, e, f] = t;
  // su = a(x+1)/2 + b(1-y)/2 + c ; X = 2su - 1 = a x - b y + (a + b + 2c - 1)
  // sv = d(x+1)/2 + e(1-y)/2 + f ; Y = 1 - 2sv = -d x + e y + (1 - d - e - 2f)
  return [a, -b, a + b + 2 * c - 1, -d, e, 1 - d - e - 2 * f];
}

/** Clip-space matrix taking sensor clip coordinates to display clip coordinates. */
export function orientationMatrix(t: UvAffine): Mat4 {
  const [m00, m01, m02, m10, m11, m12] = ndcAffineFromUv(t);
  const det = m00 * m11 - m01 * m10;
  if (Math.abs(det) < 1e-12) throw new Error('uv transform is singular');
  // inverse of the linear part, translation follows
  const i00 = m11 / det;
  const i01 = -m01 / det;
  const i10 = -m10 / det;
  const i11 = m00 / det;
  const i02 = -(i00 * m02 + i01 * m12);
  const i12 = -(i10 * m02 + i11 * m12);
  // prettier-ignore
  return mat4([
    i00, i10, 0, 0,
    i01, i11, 0, 0,
    0, 0, 1, 0,
    i02, i12, 0, 1,
  ]);
}

export interface FirstPersonParams {
  intrinsics: Intrinsics;
  near: number;
  far: number;
  fit: FitParams;
  /** Display uv -> sensor uv (default identity = landscape sensor image). */
  uvTransform?: UvAffine;
}

export interface FirstPersonProjection {
  /** Fit * Orient * P_sensor. */
  proj: Mat4;
  /** P_sensor alone (whole sensor image -> NDC). */
  sensorProj: Mat4;
  fit: Fit;
  uvTransform: UvAffine;
  displayAspect: number;
}

export function firstPersonProjection(p: FirstPersonParams): FirstPersonProjection {
  const t = p.uvTransform ?? UV_IDENTITY;
  const sensorAspect = p.intrinsics.referenceWidth / p.intrinsics.referenceHeight;
  const displayAspect = swapsAxes(t) ? 1 / sensorAspect : sensorAspect;
  const sensorProj = projectionFromIntrinsics(p.intrinsics, p.near, p.far);
  const fit = computeFit(displayAspect, p.fit);
  const proj = multiply(fitMatrix(fit), multiply(orientationMatrix(t), sensorProj));
  return { proj, sensorProj, fit, uvTransform: t, displayAspect };
}

/**
 * Background lookup (mirrors the WGSL in the background pass): output NDC -> sensor uv, or null
 * when the pixel falls outside the image (letterbox bars).
 */
export function backgroundSensorUv(
  fit: Fit,
  t: UvAffine,
  ndcX: number,
  ndcY: number,
): [number, number] | null {
  const dx = (ndcX - fit.translate[0]) / fit.scale[0];
  const dy = (ndcY - fit.translate[1]) / fit.scale[1];
  if (Math.abs(dx) > 1 || Math.abs(dy) > 1) return null;
  const [u, v] = ndcToUv(dx, dy);
  return applyUvAffine(t, u, v);
}
