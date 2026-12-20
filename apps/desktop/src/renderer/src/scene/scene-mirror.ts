/**
 * OUTPUT window: the scene it renders (SC01, decision 0014 Q17: "the output is just a renderer").
 * A mirror of the editor's document, fed by `sceneDoc.snapshot` / `sceneDoc.ops` (host/protocol.ts)
 * through the same op applier the editor uses (`@render-riff/scene`), without history. It never
 * edits the authored scene. Until the editor's first snapshot it shows the last-good scene (the
 * one it last received, saved in last-good.json), so an editor crash or a slow editor start does
 * not blank the output. Rendered by the stage-3 views (stage3/scene/, SC02).
 */
import {
  applySceneOps,
  emptyScene,
  entitiesProblem,
  isSceneName,
  repairProjectProps,
  validateScene,
  type Scene,
  type SceneLayer,
  type SceneOp,
} from '@render-riff/scene';
import type { SceneSnapshot } from '../host/protocol';
import { appSceneRegistry } from './app-registry';

export type SceneMirrorSource = 'none' | 'last-good' | 'editor';

export type SceneMirror = {
  name: string | null;
  /** Last batch applied (null: no editor snapshot yet). */
  seq: number | null;
  scene: Scene;
  runtime: Scene;
  /** Bumped on every change (renderers / last-good compare it). */
  revision: number;
  source: SceneMirrorSource;
};

export function createSceneMirror(): SceneMirror {
  return {
    name: null,
    seq: null,
    scene: emptyScene(),
    runtime: emptyScene(),
    revision: 0,
    source: 'none',
  };
}

/**
 * `raw` as a validated scene, SB03b: a project component value that no longer fits its script's
 * schema (the editor resets it a moment later) is read as the prop's default instead of refusing
 * the whole snapshot. The editor's resets reach the mirror as ops and find the default in place.
 */
function validatedLayer(raw: unknown): ReturnType<typeof validateScene> {
  const v = validateScene(raw, appSceneRegistry);
  if (v.ok) return v;
  // only a misfit of project props is repaired: the repaired layer must validate in full
  try {
    const repaired = repairProjectProps(raw as Scene, appSceneRegistry);
    return repaired.fixes.length > 0 ? validateScene(repaired.scene, appSceneRegistry) : v;
  } catch {
    return v; // not even the shape of a scene
  }
}

/** Replace the state with an editor snapshot. False (state unchanged) when it does not validate. */
export function snapshotSceneMirror(m: SceneMirror, snap: SceneSnapshot): boolean {
  const scene = validatedLayer(snap.scene);
  const runtime = validatedLayer(snap.runtime);
  // R411: the name must be a scene name, or last-good would drop the scene on its next read
  if (!scene.ok || !runtime.ok || !Number.isInteger(snap.seq) || !isSceneName(snap.name))
    return false;
  const ids = new Set(scene.scene.entities.map((e) => e.id));
  if (entitiesProblem(runtime.scene.entities, (id) => ids.has(id))) return false;
  m.name = snap.name;
  m.seq = snap.seq;
  m.scene = scene.scene;
  m.runtime = runtime.scene;
  m.source = 'editor';
  m.revision++;
  return true;
}

/**
 * Apply an op batch. `resync` (state unchanged) when it is not the next batch or does not apply:
 * the caller asks the editor for a snapshot.
 */
export function opsSceneMirror(
  m: SceneMirror,
  msg: { seq: number; layer: SceneLayer; ops: SceneOp[] },
): 'applied' | 'resync' {
  if (m.source !== 'editor' || m.seq === null || msg.seq !== m.seq + 1) return 'resync';
  const runtime = msg.layer === 'runtime';
  const other = new Set((runtime ? m.scene : m.runtime).entities.map((e) => e.id));
  try {
    const r = applySceneOps(runtime ? m.runtime : m.scene, msg.ops, {
      reserved: (id) => other.has(id),
    });
    if (runtime) m.runtime = r.scene;
    else m.scene = r.scene;
  } catch {
    return 'resync';
  }
  m.seq = msg.seq;
  m.revision++;
  return 'applied';
}

/** Start from the last-good scene (only before the editor's first snapshot). */
export function restoreSceneMirror(m: SceneMirror, saved: { name: string; scene: Scene }): boolean {
  if (m.source !== 'none') return false;
  m.name = saved.name;
  m.scene = saved.scene;
  m.runtime = emptyScene();
  m.source = 'last-good';
  m.revision++;
  return true;
}
