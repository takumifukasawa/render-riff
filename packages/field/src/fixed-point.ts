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
 * - So a cell can take FIELD_SAFE_ADDS_PER_FRAME = (2^32 - 2^31) / 2^12 = 524288 adds of the
 *   maximum size per frame without wrapping.
 * - Splat kernels add with `old = atomicAdd(cell, add)` and, when `old > 2^31` (the cell was
 *   already saturated), `atomicSub(cell, add)` back. The check uses the value the add really saw,
 *   so it has no load-then-add race. (The former `atomicLoad` guard let every thread of a
 *   dispatch read the old value before any add.)
 * - The depth splat's add is sized per dispatch (`depthSplatAdd`): all `cols * rows` samples may
 *   land in one cell (phone against a wall), so one add is at most FIELD_DEPTH_SPLAT_BUDGET /
 *   samples (budget 2^30 = half of the 2^31 headroom; the other half is left to the VFX
 *   SplatDensity lanes). 1,048,576 samples (1024 x 1024) -> add <= 1024 (density 4): they sum to
 *   <= 2^30 and can never wrap the cell. VFX lanes can still wrap only when more than
 *   2^31 / add of their own adds hit one cell in one frame (524288 at the max add).
 * The CPU mirror below is bit-exact with the WGSL / GLSL encode (`u32(d * 256 + 0.5)`).
 */
export const FIELD_FIXED_SCALE = 256;
/** Upper clamp of a stored value after each update step (2^31). */
export const FIELD_MAX_FIXED = 2 ** 31;
export const FIELD_MAX_DENSITY = FIELD_MAX_FIXED / FIELD_FIXED_SCALE;
/** Largest single add (stored units, = density 16). */
export const FIELD_MAX_ADD = 2 ** 12;
/** Total fixed-point units one depth-splat dispatch may add to a single cell (2^30). */
export const FIELD_DEPTH_SPLAT_BUDGET = 2 ** 30;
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

/**
 * The depth splat's add for `samples` samples per dispatch: encodeAdd(weight), lowered so that
 * `samples` adds into one cell sum to at most FIELD_DEPTH_SPLAT_BUDGET.
 */
export function depthSplatAdd(weight: number, samples: number): number {
  const cap = Math.floor(FIELD_DEPTH_SPLAT_BUDGET / Math.max(1, samples));
  return Math.min(encodeAdd(weight), cap);
}

/** CPU mirror of the saturating splat add (add, then undo when the previous value was > 2^31). */
export function guardedAdd(cell: number, add: number): number {
  const old = cell >>> 0;
  const next = (old + add) >>> 0;
  return old > FIELD_MAX_FIXED ? old : next;
}
