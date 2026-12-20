/**
 * V605 (decision 0024 B, scene version 7): the stored rotation `transform.r` is Euler degrees
 * `[x, y, z]`, order YXZ: R = Ry(y) * Rx(x) * Rz(z) (roll around Z first, then pitch around X,
 * then yaw around Y, in the parent's axes; three.js `'YXZ'`). Signs are this scene's right-handed
 * ones: +x looks up, +y turns left, +z rolls counter-clockwise seen from behind.
 *
 * Quaternions exist only at run time (world matrices, Orbit / Follow, blending, the gizmo); this
 * pair of pure functions is the one conversion. `quatToEulerDeg` returns the principal triple
 * (x in [-90, 90], y and z in (-180, 180]); at the singularity (|x| = 90) z = 0 with the roll
 * folded into y. With `near`, it returns the equivalent triple nearest `near` instead: either
 * branch (x, y, z) or (180 - x, y + 180, z + 180), each axis + 360k (at the singularity: near's z,
 * the fold moved into y), so a writer continues past +-180 instead of jumping.
 */
import type { EulerDeg, Quat } from './types';

/** Degrees are rounded to this step (90, not 89.99999999999999): defaults, migration, writers. */
export const ROTATION_TIDY = 1e-6;
/** Largest |value| of a stored rotation axis, in degrees. */
export const MAX_ROTATION_DEG = 1e6;
/** The error for a quaternion where Euler degrees are expected (a v6 habit). */
export const ROTATION_IS_EULER =
  'rotation is Euler degrees (YXZ); convert a quaternion with fromQuat';

const RAD = Math.PI / 180;
const STEPS = Math.round(1 / ROTATION_TIDY);

/** `v` rounded to `ROTATION_TIDY`; -0 as 0. */
export function tidyDeg(v: number): number {
  return Math.round(v * STEPS) / STEPS + 0;
}

/** Why `v` cannot be a stored rotation (`transform.r`), or null. */
export function rotationProblem(v: unknown): string | null {
  if (Array.isArray(v) && v.length === 4 && v.every((x) => typeof x === 'number'))
    return ROTATION_IS_EULER;
  if (
    !Array.isArray(v) ||
    v.length !== 3 ||
    !v.every((x) => typeof x === 'number' && Number.isFinite(x))
  )
    return 'rotation must be 3 finite numbers (Euler degrees x, y, z; YXZ)';
  if (v.some((x: number) => Math.abs(x) > MAX_ROTATION_DEG))
    return 'rotation degrees must be within +-1e6';
  return null;
}

/** Euler degrees (YXZ) -> unit quaternion [x, y, z, w]. */
export function eulerDegToQuat(e: readonly number[]): Quat {
  const hx = e[0]! * RAD * 0.5,
    hy = e[1]! * RAD * 0.5,
    hz = e[2]! * RAD * 0.5;
  const c1 = Math.cos(hx),
    c2 = Math.cos(hy),
    c3 = Math.cos(hz);
  const s1 = Math.sin(hx),
    s2 = Math.sin(hy),
    s3 = Math.sin(hz);
  // q = qy * qx * qz
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 - s1 * s2 * c3,
    c1 * c2 * c3 + s1 * s2 * s3,
  ];
}

/** (-180, 180]: -180 is written 180. */
const principal = (d: number): number => (d === -180 ? 180 : d);
/** `v` + 360k nearest `to`. */
const turnNear = (v: number, to: number): number => v + 360 * Math.round((to - v) / 360);
const distance = (a: readonly number[], b: readonly number[]): number =>
  Math.abs(a[0]! - b[0]!) + Math.abs(a[1]! - b[1]!) + Math.abs(a[2]! - b[2]!);

/**
 * Quaternion (any length but 0) -> Euler degrees (YXZ), tidy-rounded: the principal triple, or
 * with `near` the equivalent triple nearest it (see the header).
 */
export function quatToEulerDeg(q: readonly number[], near?: readonly number[]): EulerDeg {
  const n = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1;
  const x = q[0]! / n,
    y = q[1]! / n,
    z = q[2]! / n,
    w = q[3]! / n;
  // rotation matrix elements (row, column) of R = Ry * Rx * Rz
  const m11 = 1 - 2 * (y * y + z * z);
  const m13 = 2 * (x * z + y * w);
  const m21 = 2 * (x * y + z * w);
  const m22 = 1 - 2 * (x * x + z * z);
  const m23 = 2 * (y * z - x * w);
  const m31 = 2 * (x * z - y * w);
  const m33 = 1 - 2 * (x * x + y * y);
  const pitch = tidyDeg(Math.atan2(-m23, Math.hypot(m13, m33)) / RAD);
  if (Math.abs(pitch) === 90) {
    // gimbal lock: Y and Z turn about one axis (pitch +90: y - z counts; -90: y + z)
    const folded = Math.atan2(-m31, m11) / RAD;
    if (!near) return [pitch, principal(tidyDeg(folded)), 0];
    const rz = near[2]!;
    const ry = folded + (pitch > 0 ? rz : -rz);
    return [tidyDeg(turnNear(pitch, near[0]!)), tidyDeg(turnNear(ry, near[1]!)), tidyDeg(rz)];
  }
  const ex = pitch;
  const ey = principal(tidyDeg(Math.atan2(m13, m33) / RAD));
  const ez = principal(tidyDeg(Math.atan2(m21, m22) / RAD));
  if (!near) return [ex, ey, ez];
  const pick = (b: readonly number[]): EulerDeg => [
    tidyDeg(turnNear(b[0]!, near[0]!)),
    tidyDeg(turnNear(b[1]!, near[1]!)),
    tidyDeg(turnNear(b[2]!, near[2]!)),
  ];
  const a = pick([ex, ey, ez]);
  const b = pick([180 - ex, ey + 180, ez + 180]);
  return distance(b, near) < distance(a, near) ? b : a;
}

/** Script helper (`render-riff`): a quaternion -> the Euler degrees to store (principal). */
export function fromQuat(q: readonly number[]): EulerDeg {
  return quatToEulerDeg(q);
}

/** Script helper (`render-riff`): stored Euler degrees -> the quaternion. */
export function toQuat(r: readonly number[]): Quat {
  return eulerDegToQuat(r);
}
