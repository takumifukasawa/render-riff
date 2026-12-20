/**
 * Packs the stage-3 camera uniform block. The layout (CAMERA_WGSL / CAMERA_OFFSETS /
 * CAMERA_UNIFORM_BYTES) lives in @render-riff/gpu-pass so packages can paste it without importing
 * the app; it is re-exported here. Change both together (camera-rig.test.ts checks the offsets).
 */
import { CAMERA_OFFSETS, CAMERA_UNIFORM_BYTES, CAMERA_WGSL } from '@render-riff/gpu-pass';
import type { CameraFrame } from './camera-rig';
import { invert } from './mat4';

export { CAMERA_OFFSETS, CAMERA_UNIFORM_BYTES, CAMERA_WGSL };

/**
 * Pack `f` into `out`. T414: `prevViewProj` = the `viewProj` `out` held before this call (the
 * caller reuses one array per view and packs once per frame), or this frame's on the first pack
 * (an all-zero `out`), so velocity is zero until the camera moves.
 */
export function packCamera(
  f: CameraFrame,
  out = new Float32Array(CAMERA_UNIFORM_BYTES / 4),
): Float32Array {
  const o = CAMERA_OFFSETS;
  const vp = o.viewProj / 4;
  const fresh = out[vp + 15] === 0 && out[vp + 10] === 0 && out[vp] === 0;
  out.copyWithin(o.prevViewProj / 4, vp, vp + 16);
  if (fresh) out.set(f.viewProj, o.prevViewProj / 4);
  out.set(f.viewProj, o.viewProj / 4);
  out.set(invert(f.viewProj), o.invViewProj / 4);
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
