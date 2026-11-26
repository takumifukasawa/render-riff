/**
 * Third-person free camera: orbit around a target (yaw / pitch / distance) with pan and zoom.
 * Pure state + math; DOM input is mapped onto these methods by stage3/view/input.ts.
 */
import { perspectiveFov } from './conventions';
import { lookAtCameraToWorld, normalize, type Mat4, type Vec3 } from './mat4';

export const FREE_FOV_DEG = 40;
const MIN_PITCH = (-85 * Math.PI) / 180;
const MAX_PITCH = (85 * Math.PI) / 180;
const MIN_DIST = 0.2;
const MAX_DIST = 50;

export interface FreeCameraState {
  target: [number, number, number];
  /** Radians around +Y; 0 = eye on the +Z side of the target. */
  yaw: number;
  /** Radians; positive = eye above the target. */
  pitch: number;
  distance: number;
  fovYDeg: number;
}

export function defaultFreeState(): FreeCameraState {
  return { target: [0, 0, 0], yaw: 0.6, pitch: 0.45, distance: 4, fovYDeg: FREE_FOV_DEG };
}

export class FreeCamera {
  state: FreeCameraState;

  constructor(state: FreeCameraState = defaultFreeState()) {
    this.state = { ...state, target: [...state.target] };
  }

  eye(): [number, number, number] {
    const { target: t, yaw, pitch, distance: d } = this.state;
    return [
      t[0] + d * Math.cos(pitch) * Math.sin(yaw),
      t[1] + d * Math.sin(pitch),
      t[2] + d * Math.cos(pitch) * Math.cos(yaw),
    ];
  }

  cameraToWorld(): Mat4 {
    return lookAtCameraToWorld(this.eye(), this.state.target);
  }

  projection(aspect: number, near: number, far: number): Mat4 {
    return perspectiveFov(this.state.fovYDeg, aspect, near, far);
  }

  /** Radians. */
  orbit(dYaw: number, dPitch: number): void {
    this.state.yaw += dYaw;
    this.state.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, this.state.pitch + dPitch));
  }

  /** Move the target in the camera's right / up plane, in metres. */
  pan(right: number, up: number): void {
    const m = this.cameraToWorld();
    const t = this.state.target;
    for (let i = 0; i < 3; i++) t[i] = t[i]! + m[i]! * right + m[4 + i]! * up;
  }

  /** Move the target along the view direction (metres, + = forward), keeping the orbit. */
  dolly(forward: number): void {
    const m = this.cameraToWorld();
    const t = this.state.target;
    for (let i = 0; i < 3; i++) t[i] = t[i]! - m[8 + i]! * forward;
  }

  /** Multiplicative zoom: factor < 1 moves closer. */
  zoom(factor: number): void {
    this.state.distance = Math.max(MIN_DIST, Math.min(MAX_DIST, this.state.distance * factor));
  }

  /**
   * Frame the phone camera: target 1.5 m in front of it, eye behind and above, looking the same way.
   */
  frameFrom(cameraToWorld: Mat4, distance = 3): void {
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
    this.state.target = target;
    this.state.yaw = Math.atan2(-h[0], -h[2]);
    this.state.pitch = 0.45;
    this.state.distance = distance;
  }
}
