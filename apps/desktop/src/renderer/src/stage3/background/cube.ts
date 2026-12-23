/**
 * World-fixed occlusion cube (M2): placed `distance` metres in front of a camera pose, upright
 * (ARKit world +Y is up) and turned to face that camera, then fixed in world space. Drawn as an
 * opaque, simply lit mesh before the background so real foreground occludes it (stage3-view.ts).
 */
import { MESH_VERTEX_FLOATS, meshShapeVertices } from '@render-riff/gpu-pass';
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

/**
 * Unit cube (-0.5..0.5), 12 counter-clockwise triangles (front face = CCW seen from outside): the
 * cube of the shared shape table (gpu-pass `mesh-shapes.ts`) without its uv.
 */
export function cubeVertices(): Float32Array<ArrayBuffer> {
  const table = meshShapeVertices();
  const out = new Float32Array(CUBE_VERTEX_COUNT * CUBE_VERTEX_FLOATS);
  for (let i = 0; i < CUBE_VERTEX_COUNT; i++) {
    const at = i * MESH_VERTEX_FLOATS;
    out.set(table.subarray(at, at + CUBE_VERTEX_FLOATS), i * CUBE_VERTEX_FLOATS);
  }
  return out;
}

/** Uniform: model matrix (64 B; rotation part is orthogonal x uniform scale) + colour (16 B). */
export const CUBE_UNIFORM_BYTES = 80;
