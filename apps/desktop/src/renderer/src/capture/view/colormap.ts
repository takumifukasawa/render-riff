/** Depth colormap math. The WGSL in depth-gpu.ts mirrors `turbo()` (same polynomial). */

/** Colour for depth that is missing (0, NaN, negative, infinite): dark magenta, outside the ramp. */
export const INVALID_DEPTH_RGB: readonly [number, number, number] = [0.29, 0.04, 0.29];

export const DEFAULT_NEAR_M = 0.3;
export const DEFAULT_FAR_M = 5;

export function isValidDepth(d: number): boolean {
  return Number.isFinite(d) && d > 0;
}

/** Depth (m) -> 0..1 between near and far (clamped). Near maps to 0. */
export function normalizeDepth(d: number, near: number, far: number): number {
  const span = far - near;
  if (!(span > 0)) return 0;
  const t = (d - near) / span;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/** Google "Turbo" polynomial approximation (Mikhailov), t in 0..1 -> rgb 0..1. */
export function turbo(t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t));
  const x2 = x * x;
  const x3 = x2 * x;
  const x4 = x2 * x2;
  const x5 = x4 * x;
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return [
    c(
      0.13572138 +
        4.6153926 * x -
        42.66032258 * x2 +
        132.13108234 * x3 -
        152.94239396 * x4 +
        59.28637943 * x5,
    ),
    c(
      0.09140261 +
        2.19418839 * x +
        4.84296658 * x2 -
        14.18503333 * x3 +
        4.27729857 * x4 +
        2.82956604 * x5,
    ),
    c(
      0.1066733 +
        12.64194608 * x -
        60.58204836 * x2 +
        110.36276771 * x3 -
        89.90310912 * x4 +
        27.34824973 * x5,
    ),
  ];
}

/** CPU reference of the shader: depth (m) -> rgb 0..1. */
export function depthToRgb(d: number, near: number, far: number): [number, number, number] {
  if (!isValidDepth(d)) return [...INVALID_DEPTH_RGB];
  return turbo(normalizeDepth(d, near, far));
}

/** Legend ticks: `count` evenly spaced depths from near to far with their colours. */
export function legendStops(
  near: number,
  far: number,
  count: number,
): { depth: number; rgb: [number, number, number] }[] {
  const n = Math.max(2, Math.floor(count));
  return Array.from({ length: n }, (_, i) => {
    const depth = near + ((far - near) * i) / (n - 1);
    return { depth, rgb: depthToRgb(depth, near, far) };
  });
}

/** Keep near < far with a minimum gap (sliders can cross). */
export function clampRange(near: number, far: number, minGap = 0.05): [number, number] {
  const n = Math.max(0, near);
  const f = Math.max(far, n + minGap);
  return [n, f];
}
