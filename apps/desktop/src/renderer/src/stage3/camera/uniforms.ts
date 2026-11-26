/**
 * The stage-3 camera uniform block shared by every later pass (background, particles, grid).
 * Byte layout is fixed here; WGSL passes paste CAMERA_WGSL and bind one buffer of
 * CAMERA_UNIFORM_BYTES. Change both together (uniforms.test.ts checks the offsets).
 */
import type { CameraFrame } from './camera-rig';

export const CAMERA_WGSL = /* wgsl */ `
struct Camera {
  viewProj: mat4x4f,
  view: mat4x4f,
  invView: mat4x4f,
  proj: mat4x4f,
  // Capture frame bound this frame: camera-to-world (ARKit = renderer world).
  captureCameraToWorld: mat4x4f,
  // Rcam4 float4: s = (uv - 0.5) * 2; p.xy = s * invProj.xy + invProj.zw; cam = (p * d, -d).
  captureInvProj: vec4f,
  // Output NDC = display NDC * fit.xy + fit.zw.
  fit: vec4f,
  // Display uv -> sensor uv: su = dot(uvRow0.xyz, (u, v, 1)), sv = dot(uvRow1.xyz, (u, v, 1)).
  uvRow0: vec4f,
  uvRow1: vec4f,
  // near, far, output width, output height (px)
  nearFarSize: vec4f,
  // firstPersonWeight (0 free .. 1 phone), mode (0 phone, 1 free), hasCapture (0/1), unused
  misc: vec4f,
};
`;

export const CAMERA_OFFSETS = {
  viewProj: 0,
  view: 64,
  invView: 128,
  proj: 192,
  captureCameraToWorld: 256,
  captureInvProj: 320,
  fit: 336,
  uvRow0: 352,
  uvRow1: 368,
  nearFarSize: 384,
  misc: 400,
} as const;

export const CAMERA_UNIFORM_BYTES = 416;

export function packCamera(
  f: CameraFrame,
  out = new Float32Array(CAMERA_UNIFORM_BYTES / 4),
): Float32Array {
  const o = CAMERA_OFFSETS;
  out.set(f.viewProj, o.viewProj / 4);
  out.set(f.view, o.view / 4);
  out.set(f.invView, o.invView / 4);
  out.set(f.proj, o.proj / 4);
  out.set(f.captureCameraToWorld, o.captureCameraToWorld / 4);
  out.set(f.captureInvProj, o.captureInvProj / 4);
  out.set([...f.fit.scale, ...f.fit.translate], o.fit / 4);
  const t = f.uvTransform;
  out.set([t[0], t[1], t[2], 0], o.uvRow0 / 4);
  out.set([t[3], t[4], t[5], 0], o.uvRow1 / 4);
  out.set([f.near, f.far, f.outputWidth, f.outputHeight], o.nearFarSize / 4);
  out.set([f.firstPersonWeight, f.mode === 'phone' ? 0 : 1, f.hasCapture ? 1 : 0, 0], o.misc / 4);
  return out;
}
