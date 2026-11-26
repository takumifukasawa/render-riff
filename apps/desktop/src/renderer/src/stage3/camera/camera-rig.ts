/**
 * Stage-3 camera rig: the `phone` (first-person) and `free` (third-person) cameras and the animated
 * switch between them. Produces one CameraFrame per display frame for every stage-3 pass.
 *
 * - phone: pose from the latest capture frames (PoseInterpolator), projection from that frame's
 *   intrinsics fitted to the output aspect (projection.ts).
 * - free: FreeCamera (orbit / pan / zoom), FOV 40 by default.
 * - switch: `firstPersonWeight` runs 1 -> 0 over 2 s when going to free, 0 -> 1 over 0.5 s back
 *   (reversible mid-way). The camera blends with the smoothstep of the weight (pose slerp +
 *   projection lerp); later passes read the weight to fade the real-world background.
 */
import { cameraToWorldFromArkit, inverseProjectionVec4, type Intrinsics } from './conventions';
import { FreeCamera } from './free-camera';
import { identity, interpolateRigid, invert, lerpMat, multiply, type Mat4 } from './mat4';
import { PoseInterpolator } from './pose-interpolator';
import {
  firstPersonProjection,
  OUTPUT_ASPECT_16_9,
  UV_IDENTITY,
  type Fit,
  type FitMode,
  type UvAffine,
} from './projection';

export type CameraMode = 'phone' | 'free';

export const TO_FREE_SECONDS = 2;
export const TO_PHONE_SECONDS = 0.5;
export const DEFAULT_NEAR = 0.05;
export const DEFAULT_FAR = 100;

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
  /** 1 = fully first person, 0 = fully free (smoothstepped). */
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

export class CameraRig {
  readonly free = new FreeCamera();
  near: number;
  far: number;
  fitMode: FitMode;
  cropOffset: number;
  readonly outputAspect: number;
  /** Display uv -> sensor uv; T301 sets this per frame from the orientation field. */
  uvTransform: UvAffine = UV_IDENTITY;

  private modeValue: CameraMode = 'phone';
  /** Linear 0..1 (1 = phone); eased on output. */
  private weight = 1;
  private readonly poses = new PoseInterpolator();
  private latestCapture: { cameraToWorld: Mat4; intrinsics: Intrinsics } | null = null;
  private framedFree = false;

  constructor(o: RigOptions = {}) {
    this.near = o.near ?? DEFAULT_NEAR;
    this.far = o.far ?? DEFAULT_FAR;
    this.fitMode = o.fitMode ?? 'crop';
    this.cropOffset = o.cropOffset ?? 0;
    this.outputAspect = o.outputAspect ?? OUTPUT_ASPECT_16_9;
  }

  get mode(): CameraMode {
    return this.modeValue;
  }

  /** Raw (linear) transition weight, 1 = phone. */
  get linearWeight(): number {
    return this.weight;
  }

  setMode(m: CameraMode): void {
    if (m === this.modeValue) return;
    if (m === 'free' && !this.framedFree && this.latestCapture) {
      this.free.frameFrom(this.latestCapture.cameraToWorld);
      this.framedFree = true;
    }
    this.modeValue = m;
  }

  toggle(): CameraMode {
    this.setMode(this.modeValue === 'phone' ? 'free' : 'phone');
    return this.modeValue;
  }

  /** Re-frame the free camera on the phone (no-op without a capture). */
  reframe(): void {
    if (this.latestCapture) this.free.frameFrom(this.latestCapture.cameraToWorld);
  }

  /** Intrinsics of the latest capture frame (null before the first one). */
  captureIntrinsics(): Intrinsics | null {
    return this.latestCapture ? { ...this.latestCapture.intrinsics } : null;
  }

  /** Pose (cameraToWorld) of the latest capture frame (null before the first one). */
  capturePose(): Mat4 | null {
    return this.latestCapture ? this.latestCapture.cameraToWorld.slice() : null;
  }

  pushCapture(f: CaptureFramePose): void {
    const c2w = cameraToWorldFromArkit(f.cameraToWorld);
    this.poses.push({ time: f.time, localMs: f.localMs, cameraToWorld: c2w });
    this.latestCapture = { cameraToWorld: c2w, intrinsics: { ...f.intrinsics } };
  }

  /** Advance the transition by dt seconds. */
  update(dt: number): void {
    if (!(dt > 0)) return;
    if (this.modeValue === 'free') this.weight = Math.max(0, this.weight - dt / TO_FREE_SECONDS);
    else this.weight = Math.min(1, this.weight + dt / TO_PHONE_SECONDS);
  }

  frame(nowMs: number, outputWidth: number, outputHeight: number): CameraFrame {
    const aspect = outputWidth > 0 && outputHeight > 0 ? outputWidth / outputHeight : 1;
    const freeC2W = this.free.cameraToWorld();
    const freeProj = this.free.projection(aspect, this.near, this.far);
    const cap = this.latestCapture;
    const pose = this.poses.sample(nowMs);

    let c2w = freeC2W;
    let proj = freeProj;
    let w = 0;
    let fit: Fit = { scale: [1, 1], translate: [0, 0] };
    let captureCameraToWorld = identity();
    let captureInvProj: [number, number, number, number] = [1, 1, 0, 0];
    if (cap && pose) {
      const fp = firstPersonProjection({
        intrinsics: cap.intrinsics,
        near: this.near,
        far: this.far,
        fit: { mode: this.fitMode, outputAspect: aspect, offset: this.cropOffset },
        uvTransform: this.uvTransform,
      });
      fit = fp.fit;
      captureCameraToWorld = cap.cameraToWorld;
      captureInvProj = inverseProjectionVec4(cap.intrinsics);
      w = smoothstep(this.weight);
      c2w =
        w >= 1
          ? pose.cameraToWorld
          : w <= 0
            ? freeC2W
            : interpolateRigid(freeC2W, pose.cameraToWorld, w);
      proj = w >= 1 ? fp.proj : w <= 0 ? freeProj : lerpMat(freeProj, fp.proj, w);
    }
    const view = invert(c2w);
    return {
      mode: this.modeValue,
      view,
      proj,
      viewProj: multiply(proj, view),
      invView: c2w,
      captureCameraToWorld,
      captureInvProj,
      fit,
      uvTransform: this.uvTransform,
      near: this.near,
      far: this.far,
      outputWidth,
      outputHeight,
      firstPersonWeight: w,
      hasCapture: cap !== null,
    };
  }
}
