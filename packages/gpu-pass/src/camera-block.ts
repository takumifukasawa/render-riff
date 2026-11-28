/**
 * The stage-3 Camera uniform block every pass shares (background, particles, grid, overlays).
 * Byte layout is fixed here; WGSL passes paste CAMERA_WGSL and bind one buffer of
 * CAMERA_UNIFORM_BYTES (FrameContext.cameraBuffer). The host packs it (apps/desktop
 * stage3/camera/uniforms.ts `packCamera`); its test checks the offsets against the WGSL order.
 * T414 appended `invViewProj` + `prevViewProj` (previous-frame camera matrix, decision 0011 4b:
 * velocity / motion blur / TAA written by the author through the same pass API).
 */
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
  // T414: inverse of viewProj (world position from depth in the deferred lighting).
  invViewProj: mat4x4f,
  // T414: the previous frame's viewProj of this view (velocity; = viewProj on the first frame).
  prevViewProj: mat4x4f,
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
  invViewProj: 416,
  prevViewProj: 480,
} as const;

export const CAMERA_UNIFORM_BYTES = 544;
