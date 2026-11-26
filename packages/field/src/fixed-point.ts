/**
 * Fixed-point density (decision 0009). WGSL has no float atomics (only `atomic<u32>` /
 * `atomic<i32>`; LiMixer hit the same limit on Metal), so splats `atomicAdd` integers:
 *
 *   stored u32 = round(density * FIELD_FIXED_SCALE)      FIELD_FIXED_SCALE = 256
 *   density    = stored / 256                             resolution 1/256 ~ 0.0039
 *
 * Overflow handling:
 * - Every `fieldUpdate` step clamps its result to [0, FIELD_MAX_DENSITY] (stored <= 2^31, the
 *   template in crates/shader-compiler/src/field_template.rs; NaN -> 0).
 * - One add is clamped to FIELD_MAX_ADD (2^12 = density 16) by every splat kernel.
 * - So a cell can take FIELD_SAFE_ADDS_PER_FRAME = (2^32 - 2^31) / 2^12 = 524288 adds per frame
 *   without wrapping. Splat kernels additionally skip a cell whose value already exceeds 2^31
 *   (`atomicLoad` guard), so more adds only race in the window between that load and the add.
 *   Depth splat <= 4096 x 4096 samples per capture frame but spread over cells; the guard covers
 *   pathological lanes (millions of particles in one cell).
 * The CPU mirror below is bit-exact with the WGSL / GLSL encode (`u32(d * 256 + 0.5)`).
 */
export const FIELD_FIXED_SCALE = 256;
/** Upper clamp of a stored value after each update step (2^31). */
export const FIELD_MAX_FIXED = 2 ** 31;
export const FIELD_MAX_DENSITY = FIELD_MAX_FIXED / FIELD_FIXED_SCALE;
/** Largest single add (stored units, = density 16). */
export const FIELD_MAX_ADD = 2 ** 12;
/** Adds per cell and frame that can never wrap a u32 (from a clamped value <= 2^31). */
export const FIELD_SAFE_ADDS_PER_FRAME = (2 ** 32 - FIELD_MAX_FIXED) / FIELD_MAX_ADD;

const f32 = Math.fround;

/** density -> stored u32 (clamped to [0, FIELD_MAX_DENSITY], NaN -> 0), as the template writes it. */
export function encodeDensity(d: number): number {
  const v = f32(d);
  const c = v > 0 ? Math.min(v, FIELD_MAX_DENSITY) : 0;
  return Math.floor(f32(f32(c * FIELD_FIXED_SCALE) + 0.5)) >>> 0;
}

/** stored u32 -> density. */
export function decodeDensity(u: number): number {
  return f32((u >>> 0) / FIELD_FIXED_SCALE);
}

/** One splat's weight -> stored add (clamped to [0, FIELD_MAX_ADD]). */
export function encodeAdd(weight: number): number {
  const w = f32(weight);
  const c = w > 0 ? Math.min(w * FIELD_FIXED_SCALE, FIELD_MAX_ADD) : 0;
  return Math.floor(f32(c + 0.5)) >>> 0;
}

/** CPU mirror of a guarded splat add: skips when the cell is already above 2^31. */
export function guardedAdd(cell: number, add: number): number {
  if (cell >>> 0 > FIELD_MAX_FIXED) return cell >>> 0;
  return (cell + add) >>> 0;
}
