/**
 * C401 (decision 0015 "Cameras", "Live choice", "Blend and background"): the Game view's camera
 * from the scene's camera actors, evaluated once per output frame. Pure (no GPU, no DOM).
 *
 * - **Main Camera** = the first Camera actor in hierarchy order. C402 (decision 0015 Q87): it is
 *   the camera: with `live` empty (null) the Game view is its own runtime pose (its authored
 *   transform, or its Orbit / Follow) + its own lens. While `live` names a usable shot (a virtual
 *   camera: Virtual Camera / iPhone Camera) it blends to that shot's pose + lens.
 * - **Live choice**: the Camera's `live` when it is usable, else the Camera's OWN view (C402: an
 *   unusable live no longer falls to the next virtual camera in hierarchy order). No Camera actor
 *   at all: a fixed default view (the old free camera's default orbit around the origin). Usable =
 *   enabled, known (not Missing) and, for a capture camera (the iPhone Camera), the iPhone module
 *   is active (SC01: it is what poses it), the capture system is on (an enabled iPhone Source)
 *   and a capture pose exists that is fresh (a frame within CAPTURE_STALE_MS). So a stopped clip /
 *   disabled source / disabled iPhone module never leaves the game camera frozen.
 * - **Runtime poses** (the output's runtime transforms; never saved, never in the editor's
 *   document, decision 0014 Q31): every actor's pose is its world matrix in the scene this module
 *   is given (scale stripped). SA06 / SC01: that scene is the EFFECTIVE one (authored + the script
 *   override patch), so an Orbit / Follow (core-module components, `core-components.ts`) and the
 *   iPhone Camera (the `render-riff/iphone` module's `IphoneCamera`, `iphone-module.ts`: the
 *   capture pose) have already written their pose into the transform; nothing here moves an
 *   actor. The capture's LENS (projection, near / far) still comes from the capture view.
 * - **Blend**: switching to X blends from the current view over X's `blendIn` (null = the
 *   Camera's `blend`; back to the Camera's own view: the Camera's `blend`) with smoothstep(weight) (camera-rig.ts `blendCameraViews`). Back to the camera
 *   it came from mid-way reverses (weight 1 - w, at the new camera's rate, as the old phone / free
 *   switch did); to a third one blends from the frozen in-between view.
 * - **Background**: a view's background weight is 1 for a capture-driven camera (iPhone Camera or a
 *   Follow chain to it: `captureDriven`; also the Main Camera's own view when it Follows one), else 0; blended like the pose. It is the real-image
 *   background's opacity (CameraFrame.firstPersonWeight).
 */
import {
  buildIndex,
  cameraLive,
  captureDriven,
  componentEnabled,
  defaultScene,
  IPHONE_MODULE,
  isModuleActive,
  moduleRegistry,
  DEFAULT_CAMERA_BLEND,
  DEFAULT_CAMERA_FAR,
  DEFAULT_CAMERA_FOV,
  DEFAULT_CAMERA_NEAR,
  DEFAULT_ORBIT,
  findComponent,
  ORBIT_COMPONENT,
  primaryData,
  sceneCameraList,
  worldMatrices,
  type CameraKind,
  type Entity,
  type JsonObject,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import type { Stage3Input } from '../../host/protocol';
import { perspectiveFov } from './conventions';
import { blendCameraViews, type CameraMode, type CameraView, type CaptureView } from './camera-rig';
import {
  composeRigid,
  decomposeRigid,
  lookAtCameraToWorld,
  mat4,
  type Mat4,
  type Vec3,
} from './mat4';

/** The Camera's own view (live empty or unusable): its runtime pose + lens. */
export const SELF_VIEW = '@self';
/** No Camera actor in the scene: the fixed default view. */
export const DEFAULT_VIEW = '@default';

const ORBIT_MIN_PITCH = -85;
const ORBIT_MAX_PITCH = 85;
const ORBIT_MIN_DISTANCE = 0.2;
const ORBIT_MAX_DISTANCE = 50;
const DEG = Math.PI / 180;

export type SceneCamerasSource = { scene: Scene; runtime: Scene; revision: number; source: string };

type Virtual = { entity: Entity; kind: CameraKind; composited: boolean };
type Ref = { id: string } | { frozen: CameraView };

export type SceneCameras = {
  revision: number;
  registry: SceneRegistry | null;
  camera: Entity | null;
  /** The Camera's own view composites with the real image (it Follows the iPhone Camera). */
  cameraComposited: boolean;
  virtuals: Virtual[];
  byId: Map<string, Entity>;
  /** Authored world matrices (both layers). */
  world: Map<string, Mat4>;
  /** An enabled capture camera exists (the Scene view draws the capture frustum for it). */
  captureCamera: boolean;
  /** This frame's runtime poses of the entities evaluated (capture-driven / plain). */
  poses: Map<string, Mat4>;
  /**
   * G401: this frame's view of each virtual camera that can show one (a capture camera only with
   * the capture on and a pose), for the Scene view's frustums (sent with the scene frame).
   */
  views: Map<string, CameraView>;
  blend: { from: Ref | null; to: string | null; w: number };
  /** The last from-view (kept when its camera disappears mid-blend). */
  fromView: CameraView | null;
  /** The camera blended to (an entity id; null = the Camera's own view / the default view). */
  live: string | null;
  /** `phone` while the camera blended to composites with the real image. */
  mode: CameraMode;
};

export function createSceneCameras(): SceneCameras {
  return {
    revision: -1,
    registry: null,
    camera: null,
    cameraComposited: false,
    virtuals: [],
    byId: new Map(),
    world: new Map(),
    captureCamera: false,
    poses: new Map(),
    views: new Map(),
    blend: { from: null, to: null, w: 1 },
    fromView: null,
    live: null,
    mode: 'free',
  };
}

/**
 * C403 Restart: forget the blend in flight: the next update starts like the first frame after a
 * start (the live view at once). SA06: the Orbit / Follow lag state lives with the script
 * instances (the runner's Restart). The scene's authored data is unchanged.
 */
export function restartSceneCameras(s: SceneCameras): void {
  s.blend = { from: null, to: null, w: 1 };
  s.fromView = null;
}

const toMat = (m: Float32Array): Mat4 => mat4(Array.from(m));
const rigid = (m: Mat4): Mat4 => {
  const d = decomposeRigid(m);
  return composeRigid(d.rotation, d.position);
};
const num = (v: unknown, d: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : d;

/** Re-read the scene when its revision changed (both layers; none = the default scene). */
export function syncSceneCameras(
  s: SceneCameras,
  src: SceneCamerasSource | null,
  registry: SceneRegistry,
): void {
  const none = !src || src.source === 'none';
  const revision = none ? -2 : src.revision;
  if (revision === s.revision) return;
  const scene: Scene = none
    ? defaultScene()
    : { version: src.scene.version, entities: [...src.scene.entities, ...src.runtime.entities] };
  const list = sceneCameraList(scene, registry);
  s.camera = list.cameras[0] ?? null;
  s.cameraComposited = s.camera !== null && captureDriven(scene, registry, s.camera.id);
  s.virtuals = list.virtuals.map((v) => ({
    ...v,
    composited: captureDriven(scene, registry, v.entity.id),
  }));
  s.byId = new Map(scene.entities.map((e) => [e.id, e]));
  s.world = new Map();
  for (const [id, m] of worldMatrices(scene, buildIndex(scene))) s.world.set(id, toMat(m));
  s.captureCamera = s.virtuals.some(
    (v) => v.kind === 'capture' && componentEnabled(dataOf(v.entity)),
  );
  s.registry = registry;
  s.revision = revision;
}

export type SceneCamerasFrame = {
  capture: CaptureView;
  /** The capture system is on (an enabled iPhone Source, scene-systems.ts). */
  captureOn: boolean;
  /** Seconds since the last frame (blends advance by it). */
  dt: number;
  /**
   * SC01: the iPhone module (`render-riff/iphone`) is active, so the iPhone Camera follows the
   * capture in Play. Off: a capture camera is not usable (it would show the real image from its
   * authored pose). Absent = the app-wide module registry's state.
   */
  captureDriving?: boolean;
  aspect: number;
  resolveParam: (id: string) => number | undefined;
};

/**
 * The runtime pose of entity `id` this frame (memoised per frame): its world pose in the
 * (effective) scene, scale stripped. Null when there is no such entity.
 */
export function poseOf(s: SceneCameras, id: string): Mat4 | null {
  const done = s.poses.get(id);
  if (done) return done;
  if (!s.byId.has(id)) return null;
  const out = rigid(s.world.get(id) ?? mat4());
  s.poses.set(id, out);
  return out;
}

const NO_DATA: JsonObject = {};
/** V602: a camera's role data (decision 0024 accessors). */
const dataOf = (e: Entity): JsonObject => primaryData(e) ?? NO_DATA;

const captureDriving = (f: SceneCamerasFrame): boolean =>
  f.captureDriving ?? isModuleActive(moduleRegistry, IPHONE_MODULE);

/** A capture camera can show a view: the iPhone module drives it, the capture is on, a pose. */
const captureShows = (f: SceneCamerasFrame): boolean =>
  captureDriving(f) && f.captureOn && f.capture.pose !== null;

function usable(v: Virtual, f: SceneCamerasFrame): boolean {
  if (!componentEnabled(dataOf(v.entity))) return false;
  if (v.kind !== 'capture') return true;
  return captureShows(f) && f.capture.fresh;
}

/**
 * The view the Main Camera should show now (an entity id, SELF_VIEW or DEFAULT_VIEW): its usable
 * `live`, else its own view (C402; no hierarchy-order fallback any more).
 */
export function effectiveLive(s: SceneCameras, f: SceneCamerasFrame): string {
  if (!s.camera) return DEFAULT_VIEW;
  const live = cameraLive(s.camera);
  const v = live === null ? undefined : s.virtuals.find((x) => x.entity.id === live);
  if (v && usable(v, f)) return v.entity.id;
  return SELF_VIEW;
}

function lensView(c2w: Mat4, d: JsonObject, aspect: number, background: number): CameraView {
  const near = num(d['near'], DEFAULT_CAMERA_NEAR);
  const far = num(d['far'], DEFAULT_CAMERA_FAR);
  return {
    cameraToWorld: c2w,
    proj: perspectiveFov(num(d['fov'], DEFAULT_CAMERA_FOV), aspect, near, far),
    near,
    far,
    background,
  };
}

function defaultView(aspect: number): CameraView {
  const y = DEFAULT_ORBIT.yaw * DEG;
  const p = DEFAULT_ORBIT.pitch * DEG;
  const d = DEFAULT_ORBIT.distance;
  const eye: Vec3 = [d * Math.cos(p) * Math.sin(y), d * Math.sin(p), d * Math.cos(p) * Math.cos(y)];
  return lensView(lookAtCameraToWorld(eye, [0, 0, 0]), {}, aspect, 0);
}

/** The view of camera `id` this frame (null: not a camera any more). */
function viewOf(s: SceneCameras, id: string, f: SceneCamerasFrame): CameraView | null {
  if (id === DEFAULT_VIEW) return defaultView(f.aspect);
  if (id === SELF_VIEW) {
    if (!s.camera) return defaultView(f.aspect);
    const pose = poseOf(s, s.camera.id)!;
    return lensView(pose, dataOf(s.camera), f.aspect, s.cameraComposited ? 1 : 0);
  }
  const v = s.virtuals.find((x) => x.entity.id === id);
  if (!v) return null;
  const pose = poseOf(s, id)!;
  if (v.kind === 'capture') {
    const proj = f.capture.proj;
    return proj
      ? { cameraToWorld: pose, proj, near: f.capture.near, far: f.capture.far, background: 1 }
      : lensView(pose, {}, f.aspect, 1);
  }
  return lensView(pose, dataOf(v.entity), f.aspect, v.composited ? 1 : 0);
}

/** Seconds to blend to `id` (its `blendIn`; null / absent / the Camera's own = the Camera's). */
function blendSeconds(s: SceneCameras, id: string): number {
  const camBlend = num(s.camera ? dataOf(s.camera)['blend'] : undefined, DEFAULT_CAMERA_BLEND);
  const v = s.virtuals.find((x) => x.entity.id === id);
  const b = v ? dataOf(v.entity)['blendIn'] : undefined;
  return Math.max(0, typeof b === 'number' && Number.isFinite(b) ? b : camBlend);
}

/**
 * One output frame: runtime poses, the live choice, the blend. Returns the view the Game view
 * renders from (+ its mode: `phone` while the camera blended to is composited).
 */
export function updateSceneCameras(
  s: SceneCameras,
  f: SceneCamerasFrame,
  registry: SceneRegistry,
): { view: CameraView; mode: CameraMode } {
  s.registry = registry;
  s.poses = new Map();
  s.views = new Map();
  // poses once per frame, also for cameras that are not the live one
  if (s.camera) poseOf(s, s.camera.id);
  for (const v of s.virtuals) poseOf(s, v.entity.id);
  for (const v of s.virtuals) {
    if (v.kind === 'capture' && !captureShows(f)) continue;
    const view = viewOf(s, v.entity.id, f);
    if (view) s.views.set(v.entity.id, view);
  }
  const eff = effectiveLive(s, f);
  const b = s.blend;
  if (b.to === null) {
    b.to = eff;
    b.from = null;
    b.w = 1;
  } else if (eff !== b.to) {
    const reverse = b.w < 1 && b.from !== null && 'id' in b.from && b.from.id === eff;
    if (reverse) {
      b.from = { id: b.to };
      b.w = 1 - b.w;
    } else {
      const current = currentView(s, f);
      b.from = b.w >= 1 ? { id: b.to } : { frozen: current };
      b.w = 0;
    }
    b.to = eff;
  }
  const dur = blendSeconds(s, b.to);
  if (b.w < 1) b.w = dur > 0 ? Math.min(1, b.w + Math.max(0, f.dt) / dur) : 1;
  const view = currentView(s, f);
  if (b.w >= 1) {
    b.from = null;
    s.fromView = null;
  }
  s.live = b.to === SELF_VIEW || b.to === DEFAULT_VIEW ? null : b.to;
  const to = viewOf(s, b.to, f);
  s.mode = to && to.background > 0 ? 'phone' : 'free';
  return { view, mode: s.mode };
}

function currentView(s: SceneCameras, f: SceneCamerasFrame): CameraView {
  const b = s.blend;
  const to = viewOf(s, b.to ?? DEFAULT_VIEW, f) ?? defaultView(f.aspect);
  if (b.w >= 1 || b.from === null) return to;
  let from: CameraView | null;
  if ('frozen' in b.from) from = b.from.frozen;
  else from = viewOf(s, b.from.id, f) ?? s.fromView;
  if (!from) return to;
  s.fromView = from;
  return blendCameraViews(from, to, b.w);
}

/**
 * The Orbit params of the view blended to (Game view mouse / keys write them; C402: the Main
 * Camera's own Orbit while its own view shows): ids by field, or null.
 */
export function liveOrbitParams(
  s: SceneCameras,
): { yaw: string | null; pitch: string | null; distance: string | null } | null {
  const id = s.blend.to === SELF_VIEW ? (s.camera?.id ?? null) : s.blend.to;
  const e = id === null ? undefined : s.byId.get(id);
  const c = e ? (findComponent(e, ORBIT_COMPONENT)?.data as JsonObject | undefined) : undefined;
  if (!c || !componentEnabled(c)) return null;
  const ref = (k: string): string | null => {
    const p = (c[k] as { param?: unknown } | null)?.param;
    return typeof p === 'string' ? p : null;
  };
  return { yaw: ref('yaw'), pitch: ref('pitch'), distance: ref('distance') };
}

/** Old free-camera rates: 0.005 rad per drag pixel, 0.08 rad per A / D press. */
const DRAG_DEG_PER_PX = 0.005 / DEG;
const KEY_YAW_DEG = 0.08 / DEG;

/**
 * Game view input (C401, decision 0015 "Orbit": the app's default input): writes the Orbit params
 * of the view shown (the Main Camera's own Orbit with Live empty, C402; else the live shot's). Left drag = yaw / pitch, wheel = distance (x e^(0.001 deltaY)), A / D = yaw, W / S
 * = distance (-dolly m). A field given as a literal (not a param) is left alone: the mouse steers
 * params only (MIDI / timeline / palette drive the same ones). Pan, Q / E and F do nothing here.
 * True when a param changed.
 */
export function applyOrbitInput(
  s: SceneCameras,
  i: Stage3Input,
  get: (id: string) => number | undefined,
  set: (id: string, v: number) => boolean,
): boolean {
  const ids = liveOrbitParams(s);
  if (!ids) return false;
  let changed = false;
  const bump = (id: string | null, f: (v: number) => number, d: number) => {
    if (id === null) return;
    changed = set(id, f(num(get(id), d))) || changed;
  };
  const yaw = (dd: number) =>
    bump(ids.yaw, (v) => ((((v + dd + 180) % 360) + 360) % 360) - 180, DEFAULT_ORBIT.yaw);
  const pitch = (dd: number) =>
    bump(
      ids.pitch,
      (v) => Math.max(ORBIT_MIN_PITCH, Math.min(ORBIT_MAX_PITCH, v + dd)),
      DEFAULT_ORBIT.pitch,
    );
  const distance = (f: (v: number) => number) =>
    bump(
      ids.distance,
      (v) => Math.max(ORBIT_MIN_DISTANCE, Math.min(ORBIT_MAX_DISTANCE, f(v))),
      DEFAULT_ORBIT.distance,
    );
  if (i.kind === 'drag' && !i.pan) {
    yaw(-i.dx * DRAG_DEG_PER_PX);
    pitch(i.dy * DRAG_DEG_PER_PX);
  } else if (i.kind === 'wheel') distance((v) => v * Math.exp(i.deltaY * 0.001));
  else if (i.kind === 'cameraKey') {
    if (i.yaw) yaw(Math.sign(i.yaw) * KEY_YAW_DEG);
    if (i.dolly) distance((v) => v - i.dolly!);
  }
  return changed;
}

/** Name of the live camera (null: the Camera's own view / default). */
export function liveName(s: SceneCameras): string | null {
  return s.live === null ? null : (s.byId.get(s.live)?.name ?? null);
}
