/**
 * A lane's world transform (the scene entity's world matrix), applied when the lane DRAWS: the
 * simulation runs in the entity's local space and never reads it. One uniform per lane
 * (`struct LaneModel`), read by the vertex stage of every render module:
 *
 *   model      local -> world (column-major)
 *   prevModel  the model of the frame drawn before this one (velocity)
 *   normal     inverse transpose of the model's 3x3, up to a positive scale (shaders normalise)
 *   sizeScale  geometric mean of the three axis scales: quad / ribbon widths are view-space
 *
 * `prev` advances once per submitted frame (`advanceLaneModel`), not per view and not per fixed
 * step, so any number of `setLaneModel` calls between two frames give one velocity.
 * Pure (no GPU); the buffer belongs to `LaneGpu`.
 */

export const LANE_MODEL_FLOATS = 48;
export const LANE_MODEL_BYTES = LANE_MODEL_FLOATS * 4;
/** f32 offsets in the uniform (WGSL layout of `LaneModel`; mat3x3f columns are 16 B apart). */
export const LANE_MODEL_AT = { model: 0, prevModel: 16, normal: 32, sizeScale: 44 } as const;

/** Declarations of the render modules; the uniform is bound as `xf`. */
export const LANE_MODEL_WGSL = /* wgsl */ `
struct LaneModel { model: mat4x4f, prevModel: mat4x4f, normal: mat3x3f, sizeScale: f32 };
fn vfxWorld(p: vec3f) -> vec4f { return xf.model * vec4f(p, 1.0); }
fn vfxPrevWorld(p: vec3f) -> vec4f { return xf.prevModel * vec4f(p, 1.0); }
// Not normalised; a flattened axis (scale 0) keeps the local normal, so normalize() never gets 0.
fn vfxNormal(n: vec3f) -> vec3f {
  let v = xf.normal * n;
  return select(n, v, dot(v, v) > 1e-30);
}
`;

export type LaneModel = {
  readonly model: Float32Array;
  readonly prev: Float32Array;
  /** A frame was submitted with this state: a change from now on is movement. */
  drawn: boolean;
};

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function createLaneModel(): LaneModel {
  return { model: new Float32Array(IDENTITY), prev: new Float32Array(IDENTITY), drawn: false };
}

const same = (a: Float32Array, b: ArrayLike<number>): boolean =>
  a.every((v, i) => v === Math.fround(b[i]!));

/**
 * Set the model matrix (16 floats, column-major). A matrix with a non-finite value is ignored.
 * Before the first drawn frame the previous model follows (no velocity from a jump that was never
 * seen). True = the uniform changed.
 */
export function setLaneModel(m: LaneModel, matrix: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) if (!Number.isFinite(Math.fround(matrix[i]!))) return false;
  if (same(m.model, matrix)) return false;
  m.model.set(matrix);
  if (!m.drawn) m.prev.set(m.model);
  return true;
}

/** After a frame was submitted: what it drew is the previous model. True = the uniform changed. */
export function advanceLaneModel(m: LaneModel): boolean {
  m.drawn = true;
  if (same(m.prev, m.model)) return false;
  m.prev.set(m.model);
  return true;
}

/** Geometric mean of the axis scales (lengths of the 3x3's columns). */
export function laneModelSizeScale(m: ArrayLike<number>): number {
  const len = (c: number) => Math.hypot(m[c * 4]!, m[c * 4 + 1]!, m[c * 4 + 2]!);
  return Math.cbrt(len(0) * len(1) * len(2));
}

/**
 * Inverse transpose of the model's 3x3 as 9 floats (column-major), scaled so its largest entry is
 * 1: the cofactor matrix with the determinant's sign, which stays finite for a zero scale. All
 * zero (two axes flattened) = identity.
 */
export function laneModelNormal(m: ArrayLike<number>): number[] {
  const at = (c: number, r: number) => m[c * 4 + r]!;
  const cross = (a: number, b: number) => [
    at(a, 1) * at(b, 2) - at(a, 2) * at(b, 1),
    at(a, 2) * at(b, 0) - at(a, 0) * at(b, 2),
    at(a, 0) * at(b, 1) - at(a, 1) * at(b, 0),
  ];
  const n = [...cross(1, 2), ...cross(2, 0), ...cross(0, 1)];
  const det = at(0, 0) * n[0]! + at(0, 1) * n[1]! + at(0, 2) * n[2]!;
  const max = Math.max(...n.map(Math.abs));
  if (!(max > 0) || !Number.isFinite(max)) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const k = (det < 0 ? -1 : 1) / max;
  return n.map((v) => v * k + 0); // + 0: no -0
}

/** Pack the uniform (`LANE_MODEL_FLOATS` floats). */
export function writeLaneModel(out: Float32Array, m: LaneModel): void {
  out.set(m.model, LANE_MODEL_AT.model);
  out.set(m.prev, LANE_MODEL_AT.prevModel);
  const n = laneModelNormal(m.model);
  for (let c = 0; c < 3; c++) out.set(n.slice(c * 3, c * 3 + 3), LANE_MODEL_AT.normal + c * 4);
  out[LANE_MODEL_AT.sizeScale] = laneModelSizeScale(m.model);
}
