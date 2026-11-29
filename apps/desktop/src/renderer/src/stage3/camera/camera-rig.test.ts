import { describe, expect, it } from 'vitest';
import {
  blendCameraViews,
  CameraRig,
  CAPTURE_STALE_MS,
  captureViewCameraRig,
  smoothstep,
  pushCaptureCameraRig,
  createCameraRig,
  frameCameraRig,
  type CameraView,
} from './camera-rig';
import { composeRigid, decomposeRigid, mat4, transform4, transformPoint } from './mat4';
import {
  createPoseInterpolator,
  pushPoseInterpolator,
  samplePoseInterpolator,
} from './pose-interpolator';
import { CAMERA_OFFSETS, CAMERA_UNIFORM_BYTES, CAMERA_WGSL, packCamera } from './uniforms';

/** The frame of the capture view itself (the iPhone Camera live, fully composited). */
function frameOf(rig: CameraRig, now: number, w: number, h: number) {
  const c = captureViewCameraRig(rig, now, w, h);
  const view: CameraView = {
    cameraToWorld: c.pose!,
    proj: c.proj!,
    near: c.near,
    far: c.far,
    background: 1,
  };
  return frameCameraRig(rig, c, view, 'phone', w, h);
}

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

describe('CameraRig (C401: the capture side + the blend math)', () => {
  const push = (rig: CameraRig, t: number, localMs: number, c2w = yawPose(0, 0)) =>
    pushCaptureCameraRig(rig, { time: t, localMs, cameraToWorld: c2w, intrinsics: K });

  it('without capture there is no capture view (pose / projection null, not fresh)', () => {
    const c = captureViewCameraRig(createCameraRig(), 0, 1920, 1080);
    expect(c).toMatchObject({ pose: null, proj: null, fresh: false, hasCapture: false });
  });

  it('the capture view is the phone pose with the fitted intrinsics projection', () => {
    const rig = createCameraRig();
    push(rig, 1, 0, yawPose(0.3, 0.5));
    const f = frameOf(rig, 0, 1920, 1080);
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

  it('a capture goes stale after CAPTURE_STALE_MS without a frame (clip stopped)', () => {
    const rig = createCameraRig();
    push(rig, 1, 1000);
    expect(captureViewCameraRig(rig, 1000 + CAPTURE_STALE_MS - 1, 16, 9).fresh).toBe(true);
    const stale = captureViewCameraRig(rig, 1000 + CAPTURE_STALE_MS, 16, 9);
    expect(stale.fresh).toBe(false);
    expect(stale.pose).not.toBeNull(); // the last pose is kept (the iPhone Camera holds it)
    rig.held = true; // a paused clip holds its frame on purpose
    expect(captureViewCameraRig(rig, 1000 + CAPTURE_STALE_MS * 5, 16, 9).fresh).toBe(true);
  });

  it('blend: smoothstep of the weight drives pose, projection, clip and background', () => {
    expect(smoothstep(0)).toBe(0);
    expect(smoothstep(0.5)).toBe(0.5);
    expect(smoothstep(0.25)).toBeCloseTo(0.15625, 12);
    const a: CameraView = {
      cameraToWorld: mat4(yawPose(0, 0)),
      proj: mat4([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, -1, 0, 0, 1, 0]),
      near: 0.1,
      far: 10,
      background: 1,
    };
    const b: CameraView = {
      cameraToWorld: mat4(yawPose(0, 2)),
      proj: mat4([4, 0, 0, 0, 0, 4, 0, 0, 0, 0, 1, -1, 0, 0, 1, 0]),
      near: 0.3,
      far: 30,
      background: 0,
    };
    expect(blendCameraViews(a, b, 0)).toBe(a);
    expect(blendCameraViews(a, b, 1)).toBe(b);
    const q = blendCameraViews(a, b, 0.25);
    const s = smoothstep(0.25);
    expect(q.cameraToWorld[12]).toBeCloseTo(2 * s, 9);
    expect(q.proj[0]).toBeCloseTo(2 + 2 * s, 9);
    expect(q.near).toBeCloseTo(0.1 + 0.2 * s, 12);
    expect(q.background).toBeCloseTo(1 - s, 12);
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
    const f = frameOf(rig, 0, 1920, 1080);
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
    const a = frameOf(rig, 0, 1920, 1080);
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
    packCamera(frameOf(rig, 10_000, 1920, 1080), buf as Float32Array<ArrayBuffer>);
    expect(vp(CAMERA_OFFSETS.prevViewProj)).toEqual(before);
    expect(vp(CAMERA_OFFSETS.viewProj)).not.toEqual(before);
  });
});
