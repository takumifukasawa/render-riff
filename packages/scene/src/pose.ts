/**
 * SA06: rigid-pose math for scripts (Orbit / Follow and user scripts), double precision, plain
 * functions over column-major 4x4 matrices (`m[col * 4 + row]`, the scene's `Mat4` layout) and
 * `[x, y, z, w]` quaternions.
 */
import type { Quat, Vec3 } from './types';

export type Mat4d = Float64Array;

export function mat4dOf(values: ArrayLike<number>): Mat4d {
  if (values.length !== 16) throw new Error(`mat4 needs 16 numbers, got ${values.length}`);
  return Float64Array.from(values);
}

/** a * b (apply b first). */
export function multiplyPose(a: ArrayLike<number>, b: ArrayLike<number>): Mat4d {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  return out;
}

/** Inverse of an affine matrix (last row 0 0 0 1); throws when its 3x3 part is singular. */
export function invertAffine(m: ArrayLike<number>): Mat4d {
  const a = m[0]!,
    b = m[4]!,
    c = m[8]!;
  const d = m[1]!,
    e = m[5]!,
    f = m[9]!;
  const g = m[2]!,
    h = m[6]!,
    i = m[10]!;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) throw new Error('matrix is singular');
  const inv = 1 / det;
  const i00 = A * inv;
  const i01 = -(b * i - c * h) * inv;
  const i02 = (b * f - c * e) * inv;
  const i10 = B * inv;
  const i11 = (a * i - c * g) * inv;
  const i12 = -(a * f - c * d) * inv;
  const i20 = C * inv;
  const i21 = -(a * h - b * g) * inv;
  const i22 = (a * e - b * d) * inv;
  const tx = m[12]!,
    ty = m[13]!,
    tz = m[14]!;
  const out = new Float64Array(16);
  out[0] = i00;
  out[4] = i01;
  out[8] = i02;
  out[1] = i10;
  out[5] = i11;
  out[9] = i12;
  out[2] = i20;
  out[6] = i21;
  out[10] = i22;
  out[12] = -(i00 * tx + i01 * ty + i02 * tz);
  out[13] = -(i10 * tx + i11 * ty + i12 * tz);
  out[14] = -(i20 * tx + i21 * ty + i22 * tz);
  out[15] = 1;
  return out;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (l < 1e-12) throw new Error('cannot normalize a zero vector');
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Rigid transform (rotation + translation) to quaternion + position. Scale is ignored. */
export function decomposeRigid(m: ArrayLike<number>): { rotation: Quat; position: Vec3 } {
  // orthonormalise the basis columns first
  const x = normalize([m[0]!, m[1]!, m[2]!]);
  const y0: Vec3 = [m[4]!, m[5]!, m[6]!];
  const z = normalize(cross(x, y0));
  const y = cross(z, x);
  const [m00, m10, m20] = x;
  const [m01, m11, m21] = y;
  const [m02, m12, m22] = z;
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  return { rotation: q, position: [m[12]!, m[13]!, m[14]!] };
}

export function composeRigid(q: Quat, p: Vec3): Mat4d {
  const [x, y, z, w] = q;
  const xx = x * x,
    yy = y * y,
    zz = z * z;
  const xy = x * y,
    xz = x * z,
    yz = y * z;
  const wx = w * x,
    wy = w * y,
    wz = w * z;
  // prettier-ignore
  return mat4dOf([
    1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy), 0,
    2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx), 0,
    2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy), 0,
    p[0], p[1], p[2], 1,
  ]);
}

/** Shortest-path spherical interpolation. */
export function slerpQuat(a: Quat, b: Quat, t: number): Quat {
  let [bx, by, bz, bw] = b;
  let d = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (d < 0) {
    d = -d;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let s0: number;
  let s1: number;
  if (d > 0.9995) {
    s0 = 1 - t;
    s1 = t;
  } else {
    const th = Math.acos(d);
    const sn = Math.sin(th);
    s0 = Math.sin((1 - t) * th) / sn;
    s1 = Math.sin(t * th) / sn;
  }
  const q: Quat = [
    s0 * a[0] + s1 * bx,
    s0 * a[1] + s1 * by,
    s0 * a[2] + s1 * bz,
    s0 * a[3] + s1 * bw,
  ];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Camera-to-world for a camera at `eye` looking at `target` (it looks down its -Z). */
export function lookAtPose(eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): Mat4d {
  const back = normalize(sub(eye, target));
  const right = normalize(cross(up, back));
  const u = cross(back, right);
  // prettier-ignore
  return mat4dOf([
    right[0], right[1], right[2], 0,
    u[0], u[1], u[2], 0,
    back[0], back[1], back[2], 0,
    eye[0], eye[1], eye[2], 1,
  ]);
}
