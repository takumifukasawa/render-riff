/**
 * EDITOR window, Scene view tab (C403, decision 0015 Q97): the ghost of the authored pose.
 *
 * The output window runs the behaviours only while Play is on (P404 / Q110; Edit pauses them and
 * draws no ghosts). Today one behaviour still moves an actor OUTSIDE the scene: the iPhone
 * Camera's capture pose (it stays hand-written until slice C moves it onto the runner). For such
 * an actor whose pose the capture drives THIS frame, the Scene view draws its live pose normally
 * (the icon / frustum where it renders from) and its authored pose as a ghost (a translucent
 * icon; for a camera its frustum dashed); the transform / rotate gizmo and picking sit on the
 * ghost, so dragging it edits the authored transform.
 *
 * "This frame" = the scene frame carries a live pose for it (`SceneFrameCamera.cameras`; an
 * iPhone Camera has one only with the capture on and a pose). The Main Camera while a Live shot
 * drives it keeps C402's greyed gizmo + note instead.
 *
 * SA04b (decision 0023) / SA06: a script's override patch is NOT a ghost driver, and Orbit /
 * Follow are scripts now (core-module components on the runner): an actor they drive is drawn
 * once, at its effective pose, its driven fields read-only in Play (scene-view-parts.ts).
 *
 * Pure.
 */
import {
  drivenBy,
  liveLockNote,
  type Mat4,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import type { SceneFrameCameraView } from '../host/scene-tab-stream';

/** What moves the actor at run time, outside the scene (slice C adds none: it becomes a script). */
export type GhostDriver = 'capture';

/**
 * The behaviour that drives `id`'s pose from outside the scene, or null (none, or the Main Camera
 * locked by a Live shot: C402's lock path): a capture-driven type (the iPhone Camera).
 */
export function behaviourDriverOf(scene: Scene, r: SceneRegistry, id: string): GhostDriver | null {
  const e = scene.entities.find((x) => x.id === id);
  if (!e || liveLockNote(scene, r, id) !== null) return null;
  return drivenBy(r, e) === 'capture' ? 'capture' : null;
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
): Ghost[] {
  const out: Ghost[] = [];
  const seen = new Set<string>();
  // the Main Camera entry first: it is the rendered pose (its plain entry, if any, is a shot's)
  const ordered = [...cameras.filter((c) => c.main), ...cameras.filter((c) => !c.main)];
  for (const v of ordered) {
    if (seen.has(v.id)) continue;
    const driver = behaviourDriverOf(scene, r, v.id);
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
