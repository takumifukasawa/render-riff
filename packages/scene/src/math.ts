/**
 * Scene math (column-major 4x4 matrices, TRS) and the **clip-space convention** every matrix or
 * coordinate crossing a boundary uses (renderer, protocol, an export format; decision 0030 §2):
 *
 * - **World**: right-handed, +Y up, metres.
 * - **View**: x right, y up, the camera looks down -Z; view = inverse(cameraToWorld).
 * - **Clip**: x right, y up, depth z/w in 0..1 (near -> 0, far -> 1), w = -z_view. NDC (-1, -1)
 *   is the bottom-left of the render target.
 * - **Image / texture uv**: origin top-left, v down, so ndc.x = 2u - 1, ndc.y = 1 - 2v.
 * - **Matrices**: column-major, m[col * 4 + row].
 *
 * A GL player (WebGL2, three.js) remaps internally: z' = 2z - w for its -1..1 depth, and flips y
 * when it samples a render target. WebGL2 has no clip-control, so such a player loses depth
 * precision and cannot use reversed-z (accepted, 0030 §2). The ARKit -> renderer mapping lives in
 * apps/desktop `stage3/camera/conventions.ts`.
 */
import { eulerDegToQuat, quatToEulerDeg } from './rotation';
import type { Quat, Transform, Vec3 } from './types';

/** Column-major 4x4 (m[col * 4 + row]), same as the camera math and WGSL `mat4x4f`. */
export type Mat4 = Float32Array;

export function identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

/** a * b (apply b first). */
export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  return out;
}

/** Local matrix = T * R * S (columns of R scaled by s). */
export function composeTRS(t: Vec3, r: Quat, s: Vec3): Mat4 {
  const [x, y, z, w] = r;
  const n = Math.hypot(x, y, z, w) || 1;
  const qx = x / n,
    qy = y / n,
    qz = z / n,
    qw = w / n;
  const m = new Float32Array(16);
  m[0] = (1 - 2 * (qy * qy + qz * qz)) * s[0];
  m[1] = 2 * (qx * qy + qz * qw) * s[0];
  m[2] = 2 * (qx * qz - qy * qw) * s[0];
  m[4] = 2 * (qx * qy - qz * qw) * s[1];
  m[5] = (1 - 2 * (qx * qx + qz * qz)) * s[1];
  m[6] = 2 * (qy * qz + qx * qw) * s[1];
  m[8] = 2 * (qx * qz + qy * qw) * s[2];
  m[9] = 2 * (qy * qz - qx * qw) * s[2];
  m[10] = (1 - 2 * (qx * qx + qy * qy)) * s[2];
  m[12] = t[0];
  m[13] = t[1];
  m[14] = t[2];
  m[15] = 1;
  return m;
}

/**
 * V601 / V605 (decision 0024 B): the stored rotation `transform.r` (Euler degrees, YXZ) as a
 * quaternion. Every reader goes through this.
 */
export function rotationQuat(tr: Transform): Quat {
  return eulerDegToQuat(tr.r);
}

/**
 * V601 / V605: the value to store in `transform.r` for the rotation `q` (a fresh array, tidy
 * degrees): the principal triple, or with `near` (the value written last) the equivalent triple
 * nearest it, so a writer continues past +-180 instead of jumping.
 */
export function rotationFromQuat(q: Quat, near?: Transform['r']): Transform['r'] {
  return quatToEulerDeg(q, near);
}

export function localMatrix(tr: Transform): Mat4 {
  return composeTRS(tr.t, rotationQuat(tr), tr.s);
}
