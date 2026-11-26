/**
 * Device orientation -> UV transform (stage 3 / T301). Pure; no DOM, no GPU.
 *
 * The phone always sends the camera image (and depth / confidence / personMask, which share its
 * orientation) in SENSOR orientation = landscapeRight: image as sent is upright when the UI is
 * landscapeRight. Frame metadata `orientation` (UIInterfaceOrientation semantics) says which way
 * the phone UI was held; `displayTransform` is ARKit's `displayTransform(for:viewportSize:)` as the
 * CGAffineTransform [a, b, c, d, tx, ty]: normalized sensor image coords -> normalized upright
 * viewport coords (both origin top-left, y down).
 *
 * `orientationUvTransform` returns the INVERSE, what a shader / sampler needs: output (upright) UV ->
 * sensor UV, as a row-major 2x3 `[m00, m01, m02, m10, m11, m12]`:
 *   u_sensor = m00*u + m01*v + m02,   v_sensor = m10*u + m11*v + m12.
 */
import type { FrameMeta, InterfaceOrientation } from '@render-riff/frame-format';

export type Affine2x3 = readonly [number, number, number, number, number, number];

export const IDENTITY_UV: Affine2x3 = [1, 0, 0, 0, 1, 0];

/**
 * ARKit displayTransform [a, b, c, d, tx, ty] (sensor -> upright viewport; the viewport has
 * the upright image's aspect, so no crop) per interface orientation.
 * - landscapeRight: identity (sensor native).
 * - landscapeLeft: rotated 180 degrees.
 * - portrait: rotated 90 degrees clockwise (image top-left -> viewport top-right).
 * - portraitUpsideDown: rotated 90 degrees counter-clockwise.
 */
export const DISPLAY_TRANSFORMS: Record<InterfaceOrientation, readonly number[]> = {
  landscapeRight: [1, 0, 0, 1, 0, 0],
  landscapeLeft: [-1, 0, 0, -1, 1, 1],
  portrait: [0, 1, -1, 0, 1, 0],
  portraitUpsideDown: [0, -1, 1, 0, 0, 1],
};

/** CGAffineTransform [a, b, c, d, tx, ty] -> row-major 2x3. */
export function fromCgAffine(t: readonly number[]): Affine2x3 {
  const [a, b, c, d, tx, ty] = t as [number, number, number, number, number, number];
  return [a, c, tx, b, d, ty];
}

/** Inverse of a 2x3 affine map; null when singular or not finite. */
export function invertAffine(m: Affine2x3): Affine2x3 | null {
  const [a, b, tx, c, d, ty] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  const ia = d / det;
  const ib = -b / det;
  const ic = -c / det;
  const id = a / det;
  const r: Affine2x3 = [ia, ib, -(ia * tx + ib * ty), ic, id, -(ic * tx + id * ty)];
  return r.every(Number.isFinite) ? r : null;
}

export function applyAffine(m: Affine2x3, u: number, v: number): [number, number] {
  return [m[0] * u + m[1] * v + m[2], m[3] * u + m[4] * v + m[5]];
}

/** True when the transform swaps the image axes (portrait): the upright image is h x w. */
export function swapsAxes(m: Affine2x3): boolean {
  return Math.abs(m[1]) > 0.5 || Math.abs(m[3]) > 0.5;
}

/** Size of the upright image for a sensor image of `width` x `height`. */
export function uprightSize(m: Affine2x3, width: number, height: number): [number, number] {
  return swapsAxes(m) ? [height, width] : [width, height];
}

/**
 * Output (upright) UV -> sensor UV for a frame. Uses `orientation` when present (exact table, no
 * crop), else a valid invertible `displayTransform`, else identity (unknown = landscapeRight).
 */
export function orientationUvTransform(
  meta: Pick<FrameMeta, 'orientation' | 'displayTransform'>,
): Affine2x3 {
  const o = meta.orientation;
  if (o !== undefined && o in DISPLAY_TRANSFORMS) {
    return invertAffine(fromCgAffine(DISPLAY_TRANSFORMS[o]!)) ?? IDENTITY_UV;
  }
  const d = meta.displayTransform;
  if (d && d.length === 6 && d.every(Number.isFinite)) {
    return invertAffine(fromCgAffine(d)) ?? IDENTITY_UV;
  }
  return IDENTITY_UV;
}

/**
 * Canvas 2D `setTransform(a, b, c, d, e, f)` arguments drawing a sensor image of srcW x srcH (pixels)
 * upright into a dstW x dstH canvas (dst = `uprightSize(...)`). `uv` is `orientationUvTransform`.
 */
export function canvasTransform(
  uv: Affine2x3,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): [number, number, number, number, number, number] {
  const f = invertAffine(uv) ?? IDENTITY_UV; // sensor UV -> output UV
  // out_px = diag(dst) * f * diag(1/src) * src_px
  return [
    (f[0] * dstW) / srcW,
    (f[3] * dstH) / srcW,
    (f[1] * dstW) / srcH,
    (f[4] * dstH) / srcH,
    f[2] * dstW,
    f[5] * dstH,
  ];
}
