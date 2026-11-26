/**
 * World-fixed occlusion cube (M2): placed `distance` metres in front of a camera pose, upright
 * (ARKit world +Y is up) and turned to face that camera, then fixed in world space. Drawn as an
 * opaque, simply lit mesh before the background so real foreground occludes it (stage3-view.ts).
 */
import { mat4, multiply, transformPoint, type Mat4 } from '../camera/mat4';

export const DEFAULT_CUBE_DISTANCE = 1;
export const DEFAULT_CUBE_SIZE = 0.3;

/** Model matrix (unit cube -0.5..0.5 -> world) for a cube placed in front of `cameraToWorld`. */
export function placeCubeInFront(
  cameraToWorld: Mat4,
  distance = DEFAULT_CUBE_DISTANCE,
  size = DEFAULT_CUBE_SIZE,
): Mat4 {
  const centre = transformPoint(cameraToWorld, [0, 0, -distance]);
  // camera forward = -Z column; yaw only so the cube stays upright
  const fx = -cameraToWorld[8]!;
  const fz = -cameraToWorld[10]!;
  // R_y(yaw) maps -Z to (-sin, 0, -cos): match the horizontal forward
  const yaw = Math.hypot(fx, fz) > 1e-6 ? Math.atan2(-fx, -fz) : 0;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  // prettier-ignore
  const rt = mat4([
    c, 0, -s, 0,
    0, 1, 0, 0,
    s, 0, c, 0,
    centre[0], centre[1], centre[2], 1,
  ]);
  // prettier-ignore
  const scale = mat4([size, 0, 0, 0, 0, size, 0, 0, 0, 0, size, 0, 0, 0, 0, 1]);
  return multiply(rt, scale);
}

/** Position xyz + normal xyz per vertex. */
export const CUBE_VERTEX_FLOATS = 6;
export const CUBE_VERTEX_COUNT = 36;

/** Unit cube (-0.5..0.5), 12 counter-clockwise triangles (front face = CCW seen from outside). */
export function cubeVertices(): Float32Array<ArrayBuffer> {
  const out: number[] = [];
  // each face: normal, then two in-plane axes u, v with u x v = normal
  const faces: [number[], number[], number[]][] = [
    [
      [1, 0, 0],
      [0, 0, -1],
      [0, 1, 0],
    ],
    [
      [-1, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
    ],
    [
      [0, 1, 0],
      [1, 0, 0],
      [0, 0, -1],
    ],
    [
      [0, -1, 0],
      [1, 0, 0],
      [0, 0, 1],
    ],
    [
      [0, 0, 1],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 0, -1],
      [-1, 0, 0],
      [0, 1, 0],
    ],
  ];
  for (const [n, u, v] of faces) {
    const corner = (a: number, b: number) =>
      [0, 1, 2].map((k) => 0.5 * (n[k]! + a * u[k]! + b * v[k]!));
    const q = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    for (const i of [0, 1, 2, 0, 2, 3]) out.push(...q[i]!, ...n);
  }
  return new Float32Array(out);
}

/** Uniform: model matrix (64 B; rotation part is orthogonal x uniform scale) + colour (16 B). */
export const CUBE_UNIFORM_BYTES = 80;
