/**
 * The Scene view's free camera (C401: the Game view uses the scene's cameras, scene-cameras.ts):
 * orbit around a target (yaw / pitch / distance) with pan and zoom.
 * G402 Pilot mode (`state.pilot` set): an in-place camera instead of the orbit: the eye and a full
 * orientation basis (so roll survives), yaw / pitch about the camera's OWN axes, no pitch clamp.
 * Pure state + math; DOM input is mapped onto these methods by stage3/view/input.ts.
 */
import { perspectiveFov } from './conventions';
import { lookAtCameraToWorld, normalize, type Mat4, type Vec3 } from './mat4';

export const FREE_FOV_DEG = 40;
const MIN_PITCH = (-85 * Math.PI) / 180;
const MAX_PITCH = (85 * Math.PI) / 180;
const MIN_DIST = 0.2;
const MAX_DIST = 50;

/** G402: the in-place pose: eye + orthonormal camera axes in world space (+X right, +Y up, +Z back). */
export type PilotPose = {
  eye: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  back: [number, number, number];
};

export interface FreeCameraState {
  target: [number, number, number];
  /** Radians around +Y; 0 = eye on the +Z side of the target. */
  yaw: number;
  /** Radians; positive = eye above the target. */
  pitch: number;
  distance: number;
  fovYDeg: number;
  /** G402: set while piloting an actor: the camera sits at this pose (target / yaw / pitch unused). */
  pilot?: PilotPose | null;
}

export function defaultFreeState(): FreeCameraState {
  return { target: [0, 0, 0], yaw: 0.6, pitch: 0.45, distance: 4, fovYDeg: FREE_FOV_DEG };
}
export type FreeCamera = {
  state: FreeCameraState;
};

export function createFreeCamera(state: FreeCameraState = defaultFreeState()): FreeCamera {
  const self: FreeCamera = {
    state: { ...state, target: [...state.target] },
  };
  return self;
}

export function eyeFreeCamera(self: FreeCamera): [number, number, number] {
  if (self.state.pilot) return [...self.state.pilot.eye];
  const { target: t, yaw, pitch, distance: d } = self.state;
  return [
    t[0] + d * Math.cos(pitch) * Math.sin(yaw),
    t[1] + d * Math.sin(pitch),
    t[2] + d * Math.cos(pitch) * Math.cos(yaw),
  ];
}

export function cameraToWorldFreeCamera(self: FreeCamera): Mat4 {
  const p = self.state.pilot;
  if (p) {
    return [...p.right, 0, ...p.up, 0, ...p.back, 0, ...p.eye, 1] as unknown as Mat4;
  }
  return lookAtCameraToWorld(eyeFreeCamera(self), self.state.target);
}

export function projectionFreeCamera(
  self: FreeCamera,
  aspect: number,
  near: number,
  far: number,
): Mat4 {
  return perspectiveFov(self.state.fovYDeg, aspect, near, far);
}

type V3 = [number, number, number];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit3 = (a: V3): V3 | null => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-9 && Number.isFinite(l) ? [a[0] / l, a[1] / l, a[2] / l] : null;
};

/**
 * G402: the pose of a camera at `eye` looking along `forward` with `up` (any vector not parallel
 * to forward: made orthogonal, so the roll of the given up is kept). Null on a degenerate input.
 */
export function pilotPose(eye: V3, forward: V3, up: V3): PilotPose | null {
  const back = unit3([-forward[0], -forward[1], -forward[2]]);
  if (!back || !eye.every(Number.isFinite)) return null;
  const d = dot3(up, back);
  const u = unit3([up[0] - back[0] * d, up[1] - back[1] * d, up[2] - back[2] * d]);
  if (!u) return null;
  return { eye: [...eye], right: cross3(u, back), up: u, back };
}

/** Re-orthonormalise after many incremental rotations (back and up are the reference). */
function orthonormalise(p: PilotPose): void {
  const back = unit3(p.back) ?? [0, 0, 1];
  const d = dot3(p.up, back);
  const up = unit3([p.up[0] - back[0] * d, p.up[1] - back[1] * d, p.up[2] - back[2] * d]) ?? [
    0, 1, 0,
  ];
  p.back = back;
  p.up = up;
  p.right = cross3(up, back);
}

/**
 * G402 look about the camera's own axes: `yaw` about its up axis (positive = to the left),
 * `pitch` about its right axis (positive = up), radians. The roll is untouched (a pure pitch
 * keeps the right vector exactly, a pure yaw keeps the up vector exactly); no clamp, so no gimbal.
 */
export function lookPilot(p: PilotPose, yaw: number, pitch: number): void {
  if (!(Number.isFinite(yaw) && Number.isFinite(pitch))) return;
  if (yaw !== 0) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const r = p.right;
    const b = p.back;
    p.right = [r[0] * c - b[0] * s, r[1] * c - b[1] * s, r[2] * c - b[2] * s];
    p.back = [b[0] * c + r[0] * s, b[1] * c + r[1] * s, b[2] * c + r[2] * s];
  }
  if (pitch !== 0) {
    const c = Math.cos(pitch);
    const s = Math.sin(pitch);
    const u = p.up;
    const b = p.back;
    p.up = [u[0] * c + b[0] * s, u[1] * c + b[1] * s, u[2] * c + b[2] * s];
    p.back = [b[0] * c - u[0] * s, b[1] * c - u[1] * s, b[2] * c - u[2] * s];
  }
  orthonormalise(p);
}

/** G402 move along the camera's own axes (metres): `right`, `up`, `forward` (+ = ahead). */
export function movePilot(p: PilotPose, right: number, up: number, forward: number): void {
  for (let i = 0; i < 3; i++)
    p.eye[i] = p.eye[i]! + p.right[i]! * right + p.up[i]! * up - p.back[i]! * forward;
}

/** G402: enter (or update) the in-place pose. */
export function setPilotFreeCamera(self: FreeCamera, pose: PilotPose): void {
  self.state.pilot = pose;
}

/**
 * G402: leave the in-place pose; the orbit state is rebuilt from where the camera looks (the
 * roll is dropped, pitch clamped) so the view stays where it was.
 */
export function leavePilotFreeCamera(self: FreeCamera, distance = 2): void {
  const p = self.state.pilot;
  if (!p) return;
  self.state.pilot = null;
  const f: V3 = [-p.back[0], -p.back[1], -p.back[2]];
  const pitch = Math.max(
    MIN_PITCH,
    Math.min(MAX_PITCH, Math.asin(Math.max(-1, Math.min(1, -f[1])))),
  );
  const yaw = Math.atan2(-f[0], -f[2]);
  const back: V3 = [
    Math.cos(pitch) * Math.sin(yaw),
    Math.sin(pitch),
    Math.cos(pitch) * Math.cos(yaw),
  ];
  self.state.yaw = yaw;
  self.state.pitch = pitch;
  self.state.distance = distance;
  self.state.target = [
    p.eye[0] - distance * back[0],
    p.eye[1] - distance * back[1],
    p.eye[2] - distance * back[2],
  ];
}

/** Radians. */
export function orbitFreeCamera(self: FreeCamera, dYaw: number, dPitch: number): void {
  self.state.yaw += dYaw;
  self.state.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, self.state.pitch + dPitch));
}

/** Move the target in the camera's right / up plane, in metres. */
export function panFreeCamera(self: FreeCamera, right: number, up: number): void {
  const m = cameraToWorldFreeCamera(self);
  const t = self.state.target;
  for (let i = 0; i < 3; i++) t[i] = t[i]! + m[i]! * right + m[4 + i]! * up;
}

/** Move the target along the view direction (metres, + = forward), keeping the orbit. */
export function dollyFreeCamera(self: FreeCamera, forward: number): void {
  const m = cameraToWorldFreeCamera(self);
  const t = self.state.target;
  for (let i = 0; i < 3; i++) t[i] = t[i]! - m[8 + i]! * forward;
}

/** Multiplicative zoom: factor < 1 moves closer. */
export function zoomFreeCamera(self: FreeCamera, factor: number): void {
  self.state.distance = Math.max(MIN_DIST, Math.min(MAX_DIST, self.state.distance * factor));
}

/**
 * Frame the phone camera: target 1.5 m in front of it, eye behind and above, looking the same way.
 */
export function frameFromFreeCamera(self: FreeCamera, cameraToWorld: Mat4, distance = 3): void {
  const pos: Vec3 = [cameraToWorld[12]!, cameraToWorld[13]!, cameraToWorld[14]!];
  const fwd: Vec3 = [-cameraToWorld[8]!, -cameraToWorld[9]!, -cameraToWorld[10]!];
  const target: [number, number, number] = [
    pos[0] + fwd[0] * 1.5,
    pos[1] + fwd[1] * 1.5,
    pos[2] + fwd[2] * 1.5,
  ];
  // Horizontal heading of the phone; the eye sits opposite to it.
  let h: Vec3 = [fwd[0], 0, fwd[2]];
  if (Math.hypot(h[0], h[2]) < 1e-6) h = [0, 0, -1];
  h = normalize(h);
  self.state.target = target;
  self.state.yaw = Math.atan2(-h[0], -h[2]);
  self.state.pitch = 0.45;
  self.state.distance = distance;
}
