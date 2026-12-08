/**
 * C401 (decision 0015 "Cameras", Cinemachine-like): the camera components' data as scene facts,
 * pure. V604: each camera is an entity whose primary component is a camera type.
 *
 * - The **Camera** (`camera`, default "Main Camera") renders the Game view. C402: from its
 *   own pose (Orbit / Follow on it drive that at run time) + lens while `live` is null; while
 *   `live` names a shot (a virtual camera) it blends to that shot. The rendering camera is the
 *   first Camera in hierarchy order.
 * - A **virtual camera** is an entity whose primary component type has `camera` set: the core's
 *   Virtual Camera (`virtual`: its transform + lens data) or the iPhone extension's iPhone Camera
 *   (`capture`: pose + lens from the capture). The core never names the extension: it reads the
 *   registry (`ComponentTypeDef.camera`).
 * - **Orbit** / **Follow** components move any entity at run time (output side, never saved).
 *
 * The per-frame evaluation (poses, lags, live fallback, blend) is the output's
 * (apps/desktop `stage3/camera/scene-cameras.ts`); this module holds what both windows need: the
 * hierarchy-order lists, the commands' next / previous / by-name choice, which cameras composite
 * with the real image, and the inspector warnings.
 */
import { findComponent, hasComponent } from './components';
import { buildIndex, componentEnabled, traverse } from './hierarchy';
import type { SceneRegistry } from './registry';
import { primaryData, roleOf } from './role';
import type { Entity, JsonObject, Scene } from './types';

export const CAMERA_ACTOR = 'camera';
export const VIRTUAL_CAMERA_ACTOR = 'virtualCamera';
/** The iPhone extension's camera type (named as data only: default scene, migration). */
export const IPHONE_CAMERA_ACTOR = 'iphoneCamera';
export const ORBIT_COMPONENT = 'orbit';
export const FOLLOW_COMPONENT = 'follow';

/** Lens defaults (the stage-3 free camera's FOV 40, the rig's near / far). */
export const DEFAULT_CAMERA_FOV = 40;
export const DEFAULT_CAMERA_NEAR = 0.05;
export const DEFAULT_CAMERA_FAR = 100;
/** The Camera's default blend-in seconds (a virtual camera with `blendIn: null` uses it). */
export const DEFAULT_CAMERA_BLEND = 1;
/** Today's feel (the old phone / free rig): 2 s to the orbit camera, 0.5 s back to the phone. */
export const ORBIT_CAMERA_BLEND_IN = 2;
export const IPHONE_CAMERA_BLEND_IN = 0.5;
/**
 * The default Orbit's params (camera.* registry namespace, MIDI-bindable; the Game view mouse
 * writes them): the Main Camera's Orbit in a new scene (C402), the Orbit Camera preset's.
 */
export const ORBIT_PARAM_IDS = {
  yaw: 'camera.orbitYaw',
  pitch: 'camera.orbitPitch',
  distance: 'camera.orbitDistance',
} as const;
/** Default orbit (degrees / metres): the old free camera's default state. */
export const DEFAULT_ORBIT = { yaw: 35, pitch: 25, distance: 4 } as const;

export type CameraKind = 'virtual' | 'capture';

/** The camera kind of `e`'s actor type (undefined: not a virtual camera, or Missing). */
export function cameraKindOf(r: SceneRegistry, e: Entity): CameraKind | undefined {
  const role = roleOf(e, r);
  return role.kind === 'primary' ? r.components.get(role.type)?.camera : undefined;
}

/** A registered type that drives the transform at run time (`Driven by capture`), or undefined. */
export function drivenBy(r: SceneRegistry, e: Entity): string | undefined {
  const role = roleOf(e, r);
  return role.kind === 'primary' ? r.components.get(role.type)?.driven : undefined;
}

export type SceneCameraList = {
  /** Camera actors, hierarchy order (the first renders the Game view). */
  cameras: Entity[];
  /** Virtual cameras (registered `camera` kind), hierarchy order. */
  virtuals: { entity: Entity; kind: CameraKind }[];
};

/** The scene's Camera actors and virtual cameras in hierarchy order (depth-first, scene order). */
export function sceneCameraList(scene: Scene, r: SceneRegistry): SceneCameraList {
  const cameras: Entity[] = [];
  const virtuals: { entity: Entity; kind: CameraKind }[] = [];
  for (const e of traverse(buildIndex(scene))) {
    const role = roleOf(e, r);
    if (role.kind === 'primary' && role.type === CAMERA_ACTOR) cameras.push(e);
    const kind = cameraKindOf(r, e);
    if (kind) virtuals.push({ entity: e, kind });
  }
  return { cameras, virtuals };
}

/** The rendering Camera actor (first in hierarchy order), or null. */
export function mainCamera(scene: Scene, r: SceneRegistry): Entity | null {
  return sceneCameraList(scene, r).cameras[0] ?? null;
}

/** The Camera actor's `live` (null when absent / not a string). */
export function cameraLive(camera: Entity): string | null {
  const v = primaryData(camera)?.['live'];
  return typeof v === 'string' ? v : null;
}

/** `camera.live none` (C402): clears Live (the Main Camera's own view). */
export const LIVE_NONE = 'none';

/**
 * Commands `camera.next` / `camera.previous` / `camera.live <name>` (keys, palette, buttons): the
 * new `live` of the rendering Camera (null = none: the Main Camera's own view), or undefined when
 * there is nothing to change. C402: next / previous cycle [none, the ENABLED shots (virtual
 * cameras) in hierarchy order], wrapping; a live that is not in that list (unknown, disabled)
 * steps as if from none. By name: `none` clears Live; else the first virtual camera named `name`
 * (else its id), enabled or not.
 */
export function nextLive(
  scene: Scene,
  r: SceneRegistry,
  how: { step: 1 | -1 } | { name: string },
): { camera: string; live: string | null } | undefined {
  const { cameras, virtuals } = sceneCameraList(scene, r);
  const cam = cameras[0];
  if (!cam) return undefined;
  const current = cameraLive(cam);
  let live: string | null | undefined;
  if ('name' in how) {
    live =
      how.name === LIVE_NONE
        ? null
        : (
            virtuals.find((v) => v.entity.name === how.name) ??
            virtuals.find((v) => v.entity.id === how.name)
          )?.entity.id;
  } else {
    const list: (string | null)[] = [
      null,
      ...virtuals.filter((v) => componentEnabled(primaryData(v.entity))).map((v) => v.entity.id),
    ];
    if (list.length === 1) return undefined;
    const i = Math.max(0, list.indexOf(current));
    live = list[(i + how.step + list.length) % list.length];
  }
  if (live === undefined || live === current) return undefined;
  return { camera: cam.id, live };
}

/**
 * C402: the shot that drives the rendering Camera `id` from its authored `live`: an existing,
 * known (registered camera kind), enabled virtual camera; else null (Live empty, unknown, Missing
 * or disabled: the Main Camera's own view renders). A capture shot counts even without a capture
 * pose (the editor does not know the output's capture state; the Game view then shows the Main
 * Camera's own view until the pose comes, but the Live still names who takes over).
 */
export function liveShotOf(scene: Scene, r: SceneRegistry, id: string): Entity | null {
  const cam = mainCamera(scene, r);
  if (!cam || cam.id !== id) return null;
  const live = cameraLive(cam);
  const shot = live === null ? undefined : scene.entities.find((e) => e.id === live);
  if (!shot || !cameraKindOf(r, shot) || !componentEnabled(primaryData(shot))) return null;
  return shot;
}

/**
 * C402: why `id`'s transform is locked in the editor (gizmo greyed, Pilot / Align to View off, the
 * inspector's note): "Live: <name> drives the camera" while a shot drives the Main Camera, else
 * null.
 */
export function liveLockNote(scene: Scene, r: SceneRegistry, id: string): string | null {
  const shot = liveShotOf(scene, r, id);
  return shot ? `Live: ${shot.name} drives the camera` : null;
}

const targetOf = (c: JsonObject | undefined): string | null =>
  typeof c?.['target'] === 'string' ? c['target'] : null;

/**
 * True when `id`'s pose is the capture pose: an actor of kind `capture` (the iPhone Camera), or an
 * actor with a Follow whose target chain leads to one (without Orbit, which moves it off the
 * pose). Such a camera composites with the real image: the Game view shows the real-image
 * background in proportion to its blend weight.
 */
export function captureDriven(scene: Scene, r: SceneRegistry, id: string): boolean {
  const byId = new Map(scene.entities.map((e) => [e.id, e]));
  const seen = new Set<string>();
  let cur = byId.get(id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cameraKindOf(r, cur) === 'capture') return true;
    if (hasComponent(cur, ORBIT_COMPONENT)) return false;
    const follow = findComponent(cur, FOLLOW_COMPONENT)?.data as JsonObject | undefined;
    if (!follow || !componentEnabled(follow)) return false;
    const t = targetOf(follow);
    cur = t === null ? undefined : byId.get(t);
  }
  return false;
}

/**
 * Inspector warnings (0015 "Blend and background"): settings that make the 3D no longer line up
 * with the real image on a camera that composites with it.
 */
export function cameraWarnings(scene: Scene, r: SceneRegistry, id: string): string[] {
  const e = scene.entities.find((x) => x.id === id);
  if (!e) return [];
  const out: string[] = [];
  const kind = cameraKindOf(r, e);
  const driven = drivenBy(r, e);
  if (driven !== undefined) {
    for (const c of [ORBIT_COMPONENT, FOLLOW_COMPONENT])
      if (hasComponent(e, c))
        out.push(
          `${r.components.get(c)?.label ?? c} is ignored: the transform is driven by ${driven}.`,
        );
    return out;
  }
  const follow = findComponent(e, FOLLOW_COMPONENT)?.data as JsonObject | undefined;
  if (!follow || !componentEnabled(follow) || hasComponent(e, ORBIT_COMPONENT)) return out;
  const t = targetOf(follow);
  if (t === null || !captureDriven(scene, r, t)) return out;
  const lag = (k: string) => {
    const v = follow[k];
    return typeof v === 'number' && v > 0;
  };
  if (lag('positionLag') || lag('rotationLag'))
    out.push('Follow lag > 0 on a composited camera: the 3D trails the real image.');
  if (kind === 'virtual')
    out.push("The lens is not the phone's: the 3D does not line up with the real image.");
  return out;
}
