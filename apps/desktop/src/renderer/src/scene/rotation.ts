/**
 * Euler angles in degrees <-> the stored quaternion (x, y, z, w) (SC03: the inspector shows and
 * edits rotation as Euler degrees; the scene stores `transform.r` as a quaternion). Order XYZ:
 * R = Rx * Ry * Rz (the same convention as three.js `Euler` 'XYZ'). Pure.
 */
import type { Quat, Vec3 } from '@render-riff/scene';

const RAD = Math.PI / 180;

export function eulerDegToQuat(e: readonly number[]): Quat {
  const [hx, hy, hz] = [e[0]! * RAD * 0.5, e[1]! * RAD * 0.5, e[2]! * RAD * 0.5];
  const c1 = Math.cos(hx),
    c2 = Math.cos(hy),
    c3 = Math.cos(hz);
  const s1 = Math.sin(hx),
    s2 = Math.sin(hy),
    s3 = Math.sin(hz);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ];
}

const clamp1 = (v: number) => Math.min(1, Math.max(-1, v));
/** Degrees rounded to 1e-6 (90, not 89.99999999999999); -0 as 0. */
const tidy = (v: number) => Math.round(v * 1e6) / 1e6 + 0;

export function quatToEulerDeg(q: readonly number[]): Vec3 {
  const n = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1;
  const [x, y, z, w] = [q[0]! / n, q[1]! / n, q[2]! / n, q[3]! / n];
  // rotation matrix elements of R = Rx * Ry * Rz (row-major m[row][col])
  const m11 = 1 - 2 * (y * y + z * z);
  const m12 = 2 * (x * y - z * w);
  const m13 = 2 * (x * z + y * w);
  const m22 = 1 - 2 * (x * x + z * z);
  const m23 = 2 * (y * z - x * w);
  const m32 = 2 * (y * z + x * w);
  const m33 = 1 - 2 * (x * x + y * y);
  const ey = Math.asin(clamp1(m13));
  let ex: number, ez: number;
  if (Math.abs(m13) < 0.9999999) {
    ex = Math.atan2(-m23, m33);
    ez = Math.atan2(-m12, m11);
  } else {
    // gimbal lock: X and Z turn about the same axis; put it all on X
    ex = Math.atan2(m32, m22);
    ez = 0;
  }
  return [tidy(ex / RAD), tidy(ey / RAD), tidy(ez / RAD)];
}
