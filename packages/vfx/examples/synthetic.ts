/**
 * Synthetic capture + cameras for the standalone VFX example (pure, no GPU; tested by
 * synthetic.test.ts). Conventions as in the app (docs/architecture.md, Stage-3 camera):
 * right-handed, +Y up, metres, cameras look down -Z, matrices column-major, WebGPU clip depth
 * 0..1, image uv top-left.
 */
import { CAMERA_OFFSETS, CAMERA_UNIFORM_BYTES } from '@render-riff/gpu-pass';

export type Mat4 = Float32Array<ArrayBuffer>;

export interface SyntheticCapture {
  width: number;
  height: number;
  /** Metres along -Z (r32float). */
  depth: Float32Array<ArrayBuffer>;
  /** Person mask 0 / 255 (r8unorm). */
  mask: Uint8Array<ArrayBuffer>;
  /** ARConfidenceLevel 0..2 raw (r8unorm). */
  confidence: Uint8Array<ArrayBuffer>;
  /** RGBA8. */
  rgb: Uint8Array<ArrayBuffer>;
  /** Rcam4 inverse projection (s * xy + zw), for a pinhole with the given horizontal fov. */
  invProj: [number, number, number, number];
}

/** A wall at `wall` m with a sphere ("person", masked) of radius 0.35 m 1.4 m in front. */
export function syntheticCapture(
  width = 256,
  height = 192,
  fovX = (60 * Math.PI) / 180,
  wall = 2.5,
): SyntheticCapture {
  const n = width * height;
  const depth = new Float32Array(n);
  const mask = new Uint8Array(n);
  const confidence = new Uint8Array(n).fill(2);
  const rgb = new Uint8Array(n * 4);
  const tx = Math.tan(fovX / 2);
  const ty = (tx * height) / width;
  const invProj: [number, number, number, number] = [tx, -ty, 0, 0];
  const c = [0, 0, -1.4];
  const r = 0.35;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const sx = ((x + 0.5) / width - 0.5) * 2;
      const sy = ((y + 0.5) / height - 0.5) * 2;
      // ray direction at z = -1
      const dx = sx * invProj[0];
      const dy = sy * invProj[1];
      // ray-sphere: |t*d - c|^2 = r^2 with d = (dx, dy, -1)
      const a = dx * dx + dy * dy + 1;
      const b = -2 * (dx * c[0]! + dy * c[1]! - c[2]!);
      const cc = c[0]! ** 2 + c[1]! ** 2 + c[2]! ** 2 - r * r;
      const disc = b * b - 4 * a * cc;
      let d = wall;
      let person = false;
      if (disc >= 0) {
        const t = (-b - Math.sqrt(disc)) / (2 * a);
        if (t > 0 && t < wall) {
          d = t; // z-depth = t (d.z = -1)
          person = true;
        }
      }
      if (x < 4) d = 0; // a missing-depth strip (never spawns)
      depth[i] = d;
      mask[i] = person ? 255 : 0;
      const k = i * 4;
      const checker = ((x >> 4) + (y >> 4)) & 1;
      rgb[k] = person ? 240 : checker ? 60 : 30;
      rgb[k + 1] = person ? 120 : checker ? 140 : 90;
      rgb[k + 2] = person ? 80 : 200;
      rgb[k + 3] = 255;
    }
  return { width, height, depth, mask, confidence, rgb, invProj };
}

export function identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      o[c * 4 + r] = s;
    }
  return o;
}

/** Right-handed perspective, WebGPU depth 0..1 (near -> 0). */
export function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = far / (near - far);
  m[11] = -1;
  m[14] = (near * far) / (near - far);
  return m;
}

/** World -> view for an eye looking at `target` (+Y up). */
export function lookAt(eye: readonly number[], target: readonly number[]): Mat4 {
  const sub = (a: readonly number[], b: readonly number[]) => [
    a[0]! - b[0]!,
    a[1]! - b[1]!,
    a[2]! - b[2]!,
  ];
  const norm = (v: number[]) => {
    const l = Math.hypot(v[0]!, v[1]!, v[2]!);
    return v.map((x) => x / l);
  };
  const cross = (a: number[], b: number[]) => [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
  const dot = (a: number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const z = norm(sub(eye, target)); // camera +Z points back
  const x = norm(cross([0, 1, 0], z));
  const y = cross(z, x);
  return new Float32Array([
    x[0]!,
    y[0]!,
    z[0]!,
    0,
    x[1]!,
    y[1]!,
    z[1]!,
    0,
    x[2]!,
    y[2]!,
    z[2]!,
    0,
    -dot(x, eye),
    -dot(y, eye),
    -dot(z, eye),
    1,
  ]);
}

export function transformPoint(m: Mat4, p: readonly number[]): [number, number, number, number] {
  const o: [number, number, number, number] = [0, 0, 0, 0];
  for (let r = 0; r < 4; r++)
    o[r] = m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]! * (p[3] ?? 1);
  return o;
}

/** Orbiting viewer around the capture scene (capture camera fixed at the origin). */
export function viewerCamera(t: number, aspect: number): { view: Mat4; proj: Mat4 } {
  const target = [0, 0, -1.6];
  const a = Math.sin(t * 0.5) * 0.9;
  const eye = [Math.sin(a) * 2.2, 0.4, -1.6 + Math.cos(a) * 2.2];
  return { view: lookAt(eye, target), proj: perspective((50 * Math.PI) / 180, aspect, 0.05, 50) };
}

/** Packs the gpu-pass Camera uniform block (CAMERA_WGSL order). */
export function packCameraBlock(
  view: Mat4,
  proj: Mat4,
  captureInvProj: readonly number[],
  outputWidth: number,
  outputHeight: number,
): Float32Array<ArrayBuffer> {
  const o = CAMERA_OFFSETS;
  const out = new Float32Array(CAMERA_UNIFORM_BYTES / 4);
  out.set(multiply(proj, view), o.viewProj / 4);
  out.set(view, o.view / 4);
  out.set(identity(), o.invView / 4); // unused by the lanes
  out.set(proj, o.proj / 4);
  out.set(identity(), o.captureCameraToWorld / 4); // capture camera at the world origin
  out.set(captureInvProj, o.captureInvProj / 4);
  out.set([1, 1, 0, 0], o.fit / 4);
  out.set([1, 0, 0, 0], o.uvRow0 / 4);
  out.set([0, 1, 0, 0], o.uvRow1 / 4);
  out.set([0.05, 50, outputWidth, outputHeight], o.nearFarSize / 4);
  out.set([0, 1, 1, 0], o.misc / 4); // firstPersonWeight 0, free, hasCapture
  return out;
}
