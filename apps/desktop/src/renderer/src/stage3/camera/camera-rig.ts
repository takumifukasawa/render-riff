/**
 * Stage-3 camera rig: the CAPTURE side of the game camera and the blend math. C401 (decision 0015
 * "Cameras"): which camera the Game view renders from is the scene's (the Camera actor's live
 * virtual camera, `scene-cameras.ts`); this module only
 *
 * - keeps the capture pose (PoseInterpolator: interpolated between the last two capture poses by
 *   ARKit time) and builds the capture projection from that frame's intrinsics fitted to the
 *   output (projection.ts; `fitMode` / `cropOffset` / `uvTransform`): what the iPhone Camera
 *   renders with, and what the background / depth passes sample with;
 * - blends two camera views (`blendCameraViews`: pose slerp + projection lerp with the
 *   smoothstep of the linear weight, as the old phone / free switch did);
 * - packs the picked view + the capture fields into the CameraFrame every stage-3 pass consumes.
 */
import { cameraToWorldFromArkit, inverseProjectionVec4, type Intrinsics } from './conventions';
import { identity, interpolateRigid, invert, lerp, lerpMat, multiply, type Mat4 } from './mat4';
import {
  PoseInterpolator,
  createPoseInterpolator,
  pushPoseInterpolator,
  samplePoseInterpolator,
} from './pose-interpolator';
import {
  firstPersonProjection,
  OUTPUT_ASPECT_16_9,
  UV_IDENTITY,
  type Fit,
  type FitMode,
  type UvAffine,
} from './projection';

/** `phone` = the picked view composites with the real image (an iPhone Camera path), else `free`. */
export type CameraMode = 'phone' | 'free';

export const DEFAULT_NEAR = 0.05;
export const DEFAULT_FAR = 100;
/**
 * C401: a capture with no new frame for this long is "no frames" (clip stopped, phone gone): the
 * iPhone Camera is not usable as live then and the Camera falls back. A paused clip is not stale
 * (`CameraRig.held`).
 */
export const CAPTURE_STALE_MS = 1000;

export function smoothstep(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

/** The per-frame camera every stage-3 pass consumes (packed by uniforms.ts). */
export interface CameraFrame {
  mode: CameraMode;
  view: Mat4;
  proj: Mat4;
  viewProj: Mat4;
  invView: Mat4;
  /** Capture frame (the one whose depth/RGB are bound): pose and Rcam4-style inverse projection. */
  captureCameraToWorld: Mat4;
  captureInvProj: [number, number, number, number];
  /** Background fit of the capture image into the output, and its uv orientation. */
  fit: Fit;
  uvTransform: UvAffine;
  near: number;
  far: number;
  outputWidth: number;
  outputHeight: number;
  /**
   * C401: the real-image background weight = the blend weight of the capture-driven views (an
   * iPhone Camera path) in the picked view, smoothstepped: 1 = fully composited, 0 = none.
   */
  firstPersonWeight: number;
  /** True once a capture frame has been seen. */
  hasCapture: boolean;
}

export interface CaptureFramePose {
  /** ARKit timestamp, s. */
  time: number;
  localMs: number;
  /** Wire `cameraToWorld` (ARKit, column-major). */
  cameraToWorld: readonly number[];
  intrinsics: Intrinsics;
}

export interface RigOptions {
  near?: number;
  far?: number;
  fitMode?: FitMode;
  /** Offset along the cropped axis (-1..1, + = top for 4:3 in 16:9). */
  cropOffset?: number;
  outputAspect?: number;
}
export type CameraRig = {
  near: number;
  far: number;
  fitMode: FitMode;
  cropOffset: number;
  readonly outputAspect: number;
  /** Display uv -> sensor uv; T301 sets this per frame from the orientation field. */
  uvTransform: UvAffine;
  readonly poses: PoseInterpolator;
  latestCapture: { cameraToWorld: Mat4; intrinsics: Intrinsics } | null;
  /** performance.now() of the latest capture frame (-Infinity before the first). */
  lastCaptureMs: number;
  /**
   * C401: a paused clip holds its frame on purpose: the capture stays fresh (usable) without new
   * frames. Set from the capture status (stage3-runtime.ts).
   */
  held: boolean;
};

export function createCameraRig(o: RigOptions = {}): CameraRig {
  return {
    near: o.near ?? DEFAULT_NEAR,
    far: o.far ?? DEFAULT_FAR,
    fitMode: o.fitMode ?? 'crop',
    cropOffset: o.cropOffset ?? 0,
    outputAspect: o.outputAspect ?? OUTPUT_ASPECT_16_9,
    uvTransform: UV_IDENTITY,
    poses: createPoseInterpolator(),
    latestCapture: null,
    lastCaptureMs: -Infinity,
    held: false,
  };
}

/** Intrinsics of the latest capture frame (null before the first one). */
export function captureIntrinsicsCameraRig(self: CameraRig): Intrinsics | null {
  return self.latestCapture ? { ...self.latestCapture.intrinsics } : null;
}

/** Pose (cameraToWorld) of the latest capture frame (null before the first one). */
export function capturePoseCameraRig(self: CameraRig): Mat4 | null {
  return self.latestCapture ? self.latestCapture.cameraToWorld.slice() : null;
}

/**
 * SA06 / SC01: the capture pose at `nowMs` (the interpolated one; null before a pose arrived):
 * what the iPhone module (`render-riff/iphone`) gives scripts and poses the iPhone Camera with.
 */
export function sampleCapturePoseCameraRig(self: CameraRig, nowMs: number): Mat4 | null {
  return samplePoseInterpolator(self.poses, nowMs)?.cameraToWorld ?? null;
}

/** A frame arrived within CAPTURE_STALE_MS of `nowMs`, or a paused clip holds its frame. */
export function captureFreshCameraRig(self: CameraRig, nowMs: number): boolean {
  return self.held || nowMs - self.lastCaptureMs < CAPTURE_STALE_MS;
}

export function pushCaptureCameraRig(self: CameraRig, f: CaptureFramePose): void {
  const c2w = cameraToWorldFromArkit(f.cameraToWorld);
  pushPoseInterpolator(self.poses, { time: f.time, localMs: f.localMs, cameraToWorld: c2w });
  self.latestCapture = { cameraToWorld: c2w, intrinsics: { ...f.intrinsics } };
  self.lastCaptureMs = f.localMs;
}

/** The capture side of one frame: the iPhone Camera's view and the passes' capture fields. */
export type CaptureView = {
  /** Interpolated capture pose (null: no capture yet). */
  pose: Mat4 | null;
  /** The capture projection fitted to the output (null: no capture yet). */
  proj: Mat4 | null;
  /** A frame arrived within CAPTURE_STALE_MS (or a paused clip holds its frame). */
  fresh: boolean;
  near: number;
  far: number;
  fit: Fit;
  captureCameraToWorld: Mat4;
  captureInvProj: [number, number, number, number];
  hasCapture: boolean;
};

export function captureViewCameraRig(
  self: CameraRig,
  nowMs: number,
  outputWidth: number,
  outputHeight: number,
): CaptureView {
  const aspect = outputWidth > 0 && outputHeight > 0 ? outputWidth / outputHeight : 1;
  const cap = self.latestCapture;
  const pose = samplePoseInterpolator(self.poses, nowMs);
  const clip = { near: self.near, far: self.far };
  if (!cap || !pose)
    return {
      pose: null,
      proj: null,
      fresh: false,
      ...clip,
      fit: { scale: [1, 1], translate: [0, 0] },
      captureCameraToWorld: identity(),
      captureInvProj: [1, 1, 0, 0],
      hasCapture: cap !== null,
    };
  const fp = firstPersonProjection({
    intrinsics: cap.intrinsics,
    near: self.near,
    far: self.far,
    fit: { mode: self.fitMode, outputAspect: aspect, offset: self.cropOffset },
    uvTransform: self.uvTransform,
  });
  return {
    pose: pose.cameraToWorld,
    proj: fp.proj,
    fresh: captureFreshCameraRig(self, nowMs),
    ...clip,
    fit: fp.fit,
    captureCameraToWorld: cap.cameraToWorld,
    captureInvProj: inverseProjectionVec4(cap.intrinsics),
    hasCapture: true,
  };
}

/** One camera's view: pose, projection, clip range, real-image background weight (0..1). */
export type CameraView = {
  cameraToWorld: Mat4;
  proj: Mat4;
  near: number;
  far: number;
  background: number;
};

/**
 * Blend `from` -> `to` at linear weight `w` (0..1): smoothstep(w) drives the pose slerp, the
 * projection / clip lerp and the background weight (as the old phone / free switch did).
 */
export function blendCameraViews(from: CameraView, to: CameraView, w: number): CameraView {
  const s = smoothstep(w);
  if (s >= 1) return to;
  if (s <= 0) return from;
  return {
    cameraToWorld: interpolateRigid(from.cameraToWorld, to.cameraToWorld, s),
    proj: lerpMat(from.proj, to.proj, s),
    near: lerp(from.near, to.near, s),
    far: lerp(from.far, to.far, s),
    background: lerp(from.background, to.background, s),
  };
}

/** The CameraFrame of the picked view (+ the capture fields of this frame). */
export function frameCameraRig(
  self: CameraRig,
  capture: CaptureView,
  picked: CameraView,
  mode: CameraMode,
  outputWidth: number,
  outputHeight: number,
): CameraFrame {
  const c2w = picked.cameraToWorld;
  const view = invert(c2w);
  return {
    mode,
    view,
    proj: picked.proj,
    viewProj: multiply(picked.proj, view),
    invView: c2w,
    captureCameraToWorld: capture.captureCameraToWorld,
    captureInvProj: capture.captureInvProj,
    fit: capture.fit,
    uvTransform: self.uvTransform,
    near: picked.near,
    far: picked.far,
    outputWidth,
    outputHeight,
    firstPersonWeight: picked.background,
    hasCapture: capture.hasCapture,
  };
}
