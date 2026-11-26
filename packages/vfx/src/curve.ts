/**
 * Small curve LUT for "over life" blocks (SizeOverLife): a piecewise-linear curve given as
 * control keys is baked into `VFX_CURVE_SAMPLES` evenly spaced samples (t = i / (n - 1)); the
 * block stores them as live float params (`k0..k7`) and the kernel interpolates linearly
 * between neighbours. Pure: the WGSL in blocks-voxels.ts mirrors `sampleCurveLut`.
 */

export const VFX_CURVE_SAMPLES = 8;

export interface CurveKey {
  /** 0..1 */
  t: number;
  v: number;
}

/** Piecewise-linear value of `keys` (sorted by t internally) at `t`; clamps outside the keys. */
export function evalCurve(keys: readonly CurveKey[], t: number): number {
  if (keys.length === 0) return 0;
  const k = [...keys].sort((a, b) => a.t - b.t);
  const first = k[0]!;
  const last = k[k.length - 1]!;
  if (t <= first.t) return first.v;
  if (t >= last.t) return last.v;
  for (let i = 1; i < k.length; i++) {
    const b = k[i]!;
    if (t <= b.t) {
      const a = k[i - 1]!;
      const span = b.t - a.t;
      return span <= 0 ? b.v : a.v + ((b.v - a.v) * (t - a.t)) / span;
    }
  }
  return last.v;
}

/** Bake keys into `n` samples at t = i / (n - 1). */
export function buildCurveLut(keys: readonly CurveKey[], n = VFX_CURVE_SAMPLES): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(evalCurve(keys, n === 1 ? 0 : i / (n - 1)));
  return out;
}

/** Linear interpolation in a LUT at t in 0..1 (clamped); mirrors blk_SizeOverLife. */
export function sampleCurveLut(lut: ArrayLike<number>, t: number): number {
  const n = lut.length;
  if (n === 0) return 0;
  if (n === 1) return lut[0]!;
  const x = Math.min(1, Math.max(0, t)) * (n - 1);
  const i = Math.min(Math.floor(x), n - 2);
  const f = x - i;
  return lut[i]! + (lut[i + 1]! - lut[i]!) * f;
}

/** Param names of a LUT block: k0 .. k<n-1>. */
export const curveParamNames = (n = VFX_CURVE_SAMPLES): string[] =>
  Array.from({ length: n }, (_, i) => `k${i}`);

/** LUT as a node `params` object ({ k0: .., k1: .. }). */
export function curveParams(keys: readonly CurveKey[]): Record<string, number> {
  const lut = buildCurveLut(keys);
  return Object.fromEntries(lut.map((v, i) => [`k${i}`, v]));
}
