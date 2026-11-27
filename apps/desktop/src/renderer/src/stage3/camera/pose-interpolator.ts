/**
 * Smooth phone pose: keeps the last two capture poses and renders between them by time, one frame
 * interval behind the newest (alpha 0 at the moment the newest arrives -> previous pose, alpha 1 one
 * capture interval later -> newest pose, then holds). Capture runs at 30 fps and the display at 60+,
 * so without this the camera would step every other display frame.
 *
 * Time base: ARKit timestamps (seconds) give the capture interval; the local clock (ms, e.g.
 * performance.now() at receive) gives "how long ago the newest arrived". A timestamp that does not
 * advance (clip loop, phone restart) or a long gap resets to the newest pose.
 */
import { interpolateRigid, type Mat4 } from './mat4';

export interface PoseSample {
  /** ARKit timestamp, seconds. */
  time: number;
  /** Local receive time, ms. */
  localMs: number;
  cameraToWorld: Mat4;
}

export interface InterpolatedPose {
  cameraToWorld: Mat4;
  /** 0 = previous sample, 1 = newest. */
  alpha: number;
}
export type PoseInterpolator = {
  prev: PoseSample | null;
  latest: PoseSample | null;
  readonly maxGapS: number;
};

export function createPoseInterpolator(maxGapS = 0.25): PoseInterpolator {
  const self: PoseInterpolator = {
    prev: null,
    latest: null,
    maxGapS,
  };
  return self;
}

export function pushPoseInterpolator(self: PoseInterpolator, s: PoseSample): void {
  const l = self.latest;
  if (l && s.time > l.time && s.time - l.time <= self.maxGapS) {
    self.prev = l;
  } else {
    self.prev = null;
  }
  self.latest = s;
}

export function resetPoseInterpolator(self: PoseInterpolator): void {
  self.prev = null;
  self.latest = null;
}

export function hasPosePoseInterpolator(self: PoseInterpolator): boolean {
  return self.latest !== null;
}

export function samplePoseInterpolator(
  self: PoseInterpolator,
  nowMs: number,
): InterpolatedPose | null {
  const l = self.latest;
  if (!l) return null;
  const p = self.prev;
  if (!p) return { cameraToWorld: l.cameraToWorld, alpha: 1 };
  const interval = l.time - p.time;
  const alpha = Math.max(0, Math.min(1, (nowMs - l.localMs) / 1000 / interval));
  if (alpha >= 1) return { cameraToWorld: l.cameraToWorld, alpha: 1 };
  return { cameraToWorld: interpolateRigid(p.cameraToWorld, l.cameraToWorld, alpha), alpha };
}
