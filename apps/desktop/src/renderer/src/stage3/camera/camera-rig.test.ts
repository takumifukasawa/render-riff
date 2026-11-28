import { describe, expect, it } from 'vitest';
import {
  CameraRig,
  smoothstep,
  TO_FREE_SECONDS,
  TO_PHONE_SECONDS,
  pushCaptureCameraRig,
  createCameraRig,
  frameCameraRig,
  setModeCameraRig,
  updateCameraRig,
  linearWeightCameraRig,
  toggleCameraRig,
} from './camera-rig';
import { composeRigid, decomposeRigid, mat4, transform4, transformPoint } from './mat4';
import {
  createPoseInterpolator,
  pushPoseInterpolator,
  samplePoseInterpolator,
} from './pose-interpolator';
import { CAMERA_OFFSETS, CAMERA_UNIFORM_BYTES, CAMERA_WGSL, packCamera } from './uniforms';
import { cameraToWorldFreeCamera, eyeFreeCamera } from './free-camera';

const K = { fx: 200, fy: 200, cx: 128, cy: 96, referenceWidth: 256, referenceHeight: 192 };

function yawPose(a: number, x: number): number[] {
  // prettier-ignore
  return [
    Math.cos(a), 0, -Math.sin(a), 0,
    0, 1, 0, 0,
    Math.sin(a), 0, Math.cos(a), 0,
    x, 1.4, 0, 1,
  ];
}

describe('PoseInterpolator', () => {
  it('renders one capture interval behind: prev at arrival, halfway, newest after the interval', () => {
    const ip = createPoseInterpolator();
    pushPoseInterpolator(ip, { time: 10, localMs: 1000, cameraToWorld: mat4(yawPose(0, 0)) });
    expect(samplePoseInterpolator(ip, 1000)!.alpha).toBe(1); // single pose: hold it
    pushPoseInterpolator(ip, {
      time: 10 + 1 / 30,
      localMs: 1033,
      cameraToWorld: mat4(yawPose(0.2, 0.3)),
    });
    const at = (ms: number) => samplePoseInterpolator(ip, ms)!.cameraToWorld;
    expect(at(1033)[12]).toBeCloseTo(0, 9);
    const half = at(1033 + 1000 / 60);
    expect(half[12]).toBeCloseTo(0.15, 6);
    const yawHalf = decomposeRigid(half).rotation;
    const want = decomposeRigid(mat4(yawPose(0.1, 0))).rotation;
    for (let i = 0; i < 4; i++) expect(yawHalf[i]).toBeCloseTo(want[i]!, 6);
    expect(at(1100)[12]).toBeCloseTo(0.3, 9);
    expect(samplePoseInterpolator(ip, 1100)!.alpha).toBe(1);
  });

  it('does not interpolate across a timestamp reset (loop) or a long gap', () => {
    const ip = createPoseInterpolator(0.25);
    pushPoseInterpolator(ip, { time: 5, localMs: 0, cameraToWorld: mat4(yawPose(0, 0)) });
    pushPoseInterpolator(ip, { time: 1, localMs: 33, cameraToWorld: mat4(yawPose(0, 1)) });
    expect(samplePoseInterpolator(ip, 33)!.cameraToWorld[12]).toBe(1);
    pushPoseInterpolator(ip, { time: 2, localMs: 66, cameraToWorld: mat4(yawPose(0, 2)) });
    expect(samplePoseInterpolator(ip, 66)!.cameraToWorld[12]).toBe(2);
  });

  it('rigid compose/decompose round-trips', () => {
    const m = mat4(yawPose(1.1, -0.4));
    const d = decomposeRigid(m);
    const back = composeRigid(d.rotation, d.position);
    for (let i = 0; i < 16; i++) expect(back[i]).toBeCloseTo(m[i]!, 9);
  });
});

describe('CameraRig', () => {
  const push = (rig: CameraRig, t: number, localMs: number, c2w = yawPose(0, 0)) =>
    pushCaptureCameraRig(rig, { time: t, localMs, cameraToWorld: c2w, intrinsics: K });

  it('without capture it uses the free camera and reports weight 0', () => {
    const rig = createCameraRig();
    const f = frameCameraRig(rig, 0, 1920, 1080);
    expect(f.hasCapture).toBe(false);
    expect(f.firstPersonWeight).toBe(0);
    expect(f.invView).toEqual(cameraToWorldFreeCamera(rig.free));
  });

  it('phone mode copies the phone pose and the fitted intrinsics projection', () => {
    const rig = createCameraRig();
    push(rig, 1, 0, yawPose(0.3, 0.5));
    const f = frameCameraRig(rig, 0, 1920, 1080);
    expect(f.firstPersonWeight).toBe(1);
    expect(Array.from(f.invView)).toEqual(yawPose(0.3, 0.5));
    // a point on the optical axis lands at the image centre (cx, cy at the centre)
    const fwd = transformPoint(f.invView, [0, 0, -2]);
    const [x, y, , w] = transform4(f.viewProj, [...fwd, 1]);
    expect(x / w).toBeCloseTo(0, 9);
    expect(y / w).toBeCloseTo(0, 9);
    // 4:3 in 16:9 crop -> y scaled by 4/3
    expect(f.fit.scale[1]).toBeCloseTo(4 / 3, 9);
    expect(f.captureInvProj[0]).toBeCloseTo(256 / 400, 12);
  });

  it('switch to free takes 2 s, back takes 0.5 s, reversible mid-way', () => {
    const rig = createCameraRig();
    push(rig, 1, 0);
    setModeCameraRig(rig, 'free');
    updateCameraRig(rig, TO_FREE_SECONDS / 2);
    expect(linearWeightCameraRig(rig)).toBeCloseTo(0.5, 9);
    expect(frameCameraRig(rig, 0, 16, 9).firstPersonWeight).toBeCloseTo(0.5, 9);
    updateCameraRig(rig, TO_FREE_SECONDS);
    expect(linearWeightCameraRig(rig)).toBe(0);
    expect(frameCameraRig(rig, 0, 16, 9).invView).toEqual(cameraToWorldFreeCamera(rig.free));
    setModeCameraRig(rig, 'phone');
    updateCameraRig(rig, TO_PHONE_SECONDS / 4);
    expect(linearWeightCameraRig(rig)).toBeCloseTo(0.25, 9);
    setModeCameraRig(rig, 'free'); // reverse mid-way: continues from 0.25 at the free rate
    updateCameraRig(rig, 0.1);
    expect(linearWeightCameraRig(rig)).toBeCloseTo(0.25 - 0.1 / TO_FREE_SECONDS, 9);
    expect(toggleCameraRig(rig)).toBe('phone');
    updateCameraRig(rig, 10);
    expect(linearWeightCameraRig(rig)).toBe(1);
  });

  it('weight is eased with smoothstep and the blended camera lies between both', () => {
    expect(smoothstep(0)).toBe(0);
    expect(smoothstep(0.5)).toBe(0.5);
    expect(smoothstep(0.25)).toBeCloseTo(0.15625, 12);
    const rig = createCameraRig();
    push(rig, 1, 0, yawPose(0, 0));
    setModeCameraRig(rig, 'free');
    const freeEye = eyeFreeCamera(rig.free);
    updateCameraRig(rig, TO_FREE_SECONDS * 0.5);
    const f = frameCameraRig(rig, 0, 16, 9);
    expect(f.invView[12]).toBeCloseTo(freeEye[0] * 0.5, 9);
    expect(f.invView[13]).toBeCloseTo((freeEye[1] + 1.4) * 0.5, 9);
  });

  it('first switch to free frames the phone (target ahead of it, eye behind)', () => {
    const rig = createCameraRig();
    push(rig, 1, 0, yawPose(0, 0)); // phone at (0,1.4,0) looking -Z
    setModeCameraRig(rig, 'free');
    const t = rig.free.state.target;
    expect(t[2]).toBeCloseTo(-1.5, 9);
    expect(eyeFreeCamera(rig.free)[2]).toBeGreaterThan(0);
  });
});

describe('camera uniforms', () => {
  it('packs the frame at the documented offsets', () => {
    const rig = createCameraRig();
    pushCaptureCameraRig(rig, {
      time: 1,
      localMs: 0,
      cameraToWorld: yawPose(0, 0.25),
      intrinsics: K,
    });
    const f = frameCameraRig(rig, 0, 1920, 1080);
    const buf = packCamera(f);
    expect(buf.byteLength).toBe(CAMERA_UNIFORM_BYTES);
    expect(buf[CAMERA_OFFSETS.invView / 4 + 12]).toBeCloseTo(0.25, 6);
    expect(buf[CAMERA_OFFSETS.captureCameraToWorld / 4 + 13]).toBeCloseTo(1.4, 6);
    expect(
      Array.from(buf.slice(CAMERA_OFFSETS.nearFarSize / 4, CAMERA_OFFSETS.nearFarSize / 4 + 4)),
    ).toEqual([Math.fround(f.near), Math.fround(f.far), 1920, 1080]);
    expect(buf[CAMERA_OFFSETS.misc / 4]).toBe(1);
    expect(buf[CAMERA_OFFSETS.uvRow0 / 4]).toBe(1);
    expect(buf[CAMERA_OFFSETS.uvRow1 / 4 + 1]).toBe(1);
  });

  it('WGSL struct lists the fields in offset order', () => {
    const names = [...CAMERA_WGSL.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]);
    expect(names).toEqual(Object.keys(CAMERA_OFFSETS));
    const last = Object.values(CAMERA_OFFSETS).at(-1)!;
    // the block ends with a mat4x4f (prevViewProj, T414)
    expect(CAMERA_WGSL).toMatch(/prevViewProj: mat4x4f,\s*\};/);
    expect(CAMERA_UNIFORM_BYTES).toBe(last + 64);
  });

  it('T414: invViewProj inverts viewProj; prevViewProj is the previous pack (this frame on the first)', () => {
    const rig = createCameraRig();
    pushCaptureCameraRig(rig, {
      time: 1,
      localMs: 0,
      cameraToWorld: yawPose(0, 0.25),
      intrinsics: K,
    });
    const a = frameCameraRig(rig, 0, 1920, 1080);
    const buf = packCamera(a);
    const vp = (o: number) => Array.from(buf.slice(o / 4, o / 4 + 16));
    expect(vp(CAMERA_OFFSETS.prevViewProj)).toEqual(vp(CAMERA_OFFSETS.viewProj));
    // viewProj x invViewProj = identity
    const m = vp(CAMERA_OFFSETS.viewProj);
    const inv = vp(CAMERA_OFFSETS.invViewProj);
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += m[k * 4 + r]! * inv[c * 4 + k]!;
        expect(s).toBeCloseTo(r === c ? 1 : 0, 3);
      }
    const before = vp(CAMERA_OFFSETS.viewProj);
    pushCaptureCameraRig(rig, {
      time: 2,
      localMs: 1,
      cameraToWorld: yawPose(0.3, 0.5),
      intrinsics: K,
    });
    packCamera(frameCameraRig(rig, 10_000, 1920, 1080), buf as Float32Array<ArrayBuffer>);
    expect(vp(CAMERA_OFFSETS.prevViewProj)).toEqual(before);
    expect(vp(CAMERA_OFFSETS.viewProj)).not.toEqual(before);
  });
});
