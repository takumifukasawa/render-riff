/**
 * EDITOR window, Scene view tab (C403, decision 0015 Q97): the ghost of the authored pose.
 *
 * The output window runs the behaviours only while Play is on (P404 / Q110, superseding Q97's
 * always-playing Standalone; Edit pauses them and draws no ghosts): behaviours move actors there (an Orbit or a
 * Follow on any actor, the iPhone Camera's capture pose), while the editor edits the authored
 * scene. For an actor whose pose a behaviour drives THIS frame, the Scene view draws its live pose
 * normally (the icon / frustum where it renders from) and its authored pose as a ghost (a
 * translucent icon; for a camera its frustum dashed); the transform / rotate gizmo and picking
 * sit on the ghost, so dragging it edits the authored transform (one transaction per drag, as for
 * any actor). With an Orbit the authored transform does not show in the Game view at all (the
 * pivot is the Orbit's target, else the world origin): it is the pose the actor has once the Orbit
 * is removed or disabled.
 *
 * "This frame" = the scene frame carries a live pose for it (`SceneFrameCamera.cameras`: the
 * output evaluates Orbit / Follow / capture poses for the Main Camera and the virtual cameras; an
 * iPhone Camera has one only with the capture on and a pose). An Orbit / Follow on a light or an
 * Empty is not evaluated by the output today, so it gets no ghost: the authored pose is where it
 * renders. The Main Camera while a Live shot drives it keeps C402's greyed gizmo + note instead.
 *
 * SA04: a script's override patch driving an actor's transform (`scriptDriven`, from the output's
 * `script.overrides`) is a driver too (`script`, after the behaviours): a camera gets the dashed
 * frustum here; the other actors get their ghost in scene-view-parts.ts (icon, mesh / SDF box).
 *
 * Pure.
 */
import {
  componentEnabled,
  drivenBy,
  findComponent,
  FOLLOW_COMPONENT,
  liveLockNote,
  ORBIT_COMPONENT,
  type JsonObject,
  type Mat4,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import type { SceneFrameCameraView } from '../host/scene-tab-stream';

/** What moves the actor at run time. */
export type GhostDriver = 'orbit' | 'follow' | 'capture' | 'script';

/**
 * The behaviour that drives `id`'s pose from the authored scene, or null (none, or the Main
 * Camera locked by a Live shot: C402's lock path). The output's evaluation order: a capture-driven
 * type, then an enabled Orbit, then an enabled Follow with an existing target.
 */
export function behaviourDriverOf(scene: Scene, r: SceneRegistry, id: string): GhostDriver | null {
  const e = scene.entities.find((x) => x.id === id);
  if (!e || liveLockNote(scene, r, id) !== null) return null;
  if (drivenBy(r, e) === 'capture') return 'capture';
  const orbit = findComponent(e, ORBIT_COMPONENT)?.data as JsonObject | undefined;
  if (orbit && componentEnabled(orbit)) return 'orbit';
  const follow = findComponent(e, FOLLOW_COMPONENT)?.data as JsonObject | undefined;
  const target = follow?.['target'];
  if (
    follow &&
    componentEnabled(follow) &&
    typeof target === 'string' &&
    target !== id &&
    scene.entities.some((x) => x.id === target)
  )
    return 'follow';
  return null;
}

export type Ghost = {
  id: string;
  driver: GhostDriver;
  /** The authored world pose, scale stripped (a camera-to-world for the dashed frustum). */
  authored: Mat4;
  /** The live pose this frame (column-major camera-to-world, as sent with the frame). */
  live: number[];
  /** The projection sent with the frame (the ghost frustum uses the same lens). */
  proj: number[];
  /** The Main Camera entry (the view the Game view rendered). */
  main: boolean;
};

/** Rotation + translation of `m` (each basis column normalised). */
export function rigidPose(m: Mat4): Mat4 {
  const out = Array.from(m);
  for (const c of [0, 4, 8]) {
    const l = Math.hypot(out[c]!, out[c + 1]!, out[c + 2]!) || 1;
    for (let k = 0; k < 3; k++) out[c + k] = out[c + k]! / l;
  }
  return out as unknown as Mat4;
}

/** The ghosts of this frame: a behaviour-driven actor with a live pose in the frame. */
export function ghostsOf(
  scene: Scene,
  r: SceneRegistry,
  worlds: ReadonlyMap<string, Mat4>,
  cameras: readonly SceneFrameCameraView[],
  scriptDriven: ReadonlySet<string> = new Set(),
): Ghost[] {
  const out: Ghost[] = [];
  const seen = new Set<string>();
  // the Main Camera entry first: it is the rendered pose (its plain entry, if any, is a shot's)
  const ordered = [...cameras.filter((c) => c.main), ...cameras.filter((c) => !c.main)];
  for (const v of ordered) {
    if (seen.has(v.id)) continue;
    const driver: GhostDriver | null =
      behaviourDriverOf(scene, r, v.id) ?? (scriptDriven.has(v.id) ? 'script' : null);
    const w = worlds.get(v.id);
    if (!driver || !w) continue;
    seen.add(v.id);
    out.push({
      id: v.id,
      driver,
      authored: rigidPose(w),
      live: v.c2w,
      proj: v.proj,
      main: v.main === true,
    });
  }
  return out;
}
