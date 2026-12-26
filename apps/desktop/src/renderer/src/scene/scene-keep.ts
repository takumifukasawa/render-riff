/**
 * EDITOR window (SA07, decision 0022 C "Keep this value", decision 0023): "Keep after Stop" on
 * one value during Play. The inspector's row button, the command `scene.keepAfterStop` and the
 * API method `scene.keep` all end here. A mark is an entity id + a scene path; on Stop the store
 * writes the marked values to the authored scene (scene-store.ts `endPlayEditorScene`). A mark on
 * a script-driven field (`transform.t|r|s`, SA05c `components.<id>.data.<key>`
 * or a component's whole data) is also told to the output
 * (`script.keep`) so that field's value reaches the editor unthrottled: the value at Stop is the
 * last frame's, not up to 100 ms old.
 *
 * Plain data + functions.
 */
import {
  ACTOR_GONE,
  readEntityPath,
  takesMaterial,
  unstoredDataValue,
  type Entity,
  type KeepMark,
  type Scene,
  type ScenePath,
} from '@render-riff/scene';
import type { EngineCommand } from '../host/protocol';
import { idAddressedPath, scriptFieldOfPath } from '../scripts/script-overrides';
import { appSceneRegistry } from './app-registry';
import { playingEditorScene, setKeepEditorScene, type EditorScene } from './scene-store';

/**
 * M2b-3: `path` is the material choice of a mesh or an SDF object or a value of its material the entity stores none of:
 * a script or a Play edit may write one, and Stop then stores it.
 */
function storableMaterialValue(e: Entity, path: ScenePath): boolean {
  const item = path[0] === 'components' ? e.components.find((c) => c.id === path[1]) : undefined;
  if (!item || !takesMaterial(item.type) || path[2] !== 'data') return false;
  const keys = path.slice(3).map(String);
  return (
    (keys.length === 1 && keys[0] === 'material') ||
    unstoredDataValue(item, keys, appSceneRegistry) !== undefined
  );
}

/** Why `mark` cannot be kept now (plain words), or null. */
export function keepProblem(store: EditorScene, mark: KeepMark): string | null {
  if (!playingEditorScene(store)) return 'Keep after Stop works during Play only';
  if (!Array.isArray(mark.path) || mark.path.length === 0) return 'path must not be empty';
  if (mark.path[0] === 'id' || mark.path[0] === 'parent')
    return `${String(mark.path[0])} cannot be kept`;
  // V6R01 (decision 0024 A "One path form"): the same message as ops / the override patch
  if (mark.path[0] === 'actor') return `${mark.path.join('.')}: ${ACTOR_GONE}`;
  const e = store.doc.scene.entities.find((x) => x.id === mark.id);
  if (!e) return `no entity ${mark.id} in the scene`;
  if (!readEntityPath(e, mark.path).found && !storableMaterialValue(e, mark.path))
    return `${mark.id} has no value at ${mark.path.join('.')}`;
  return null;
}

/**
 * RV02: a structural path the scripts' fields lie under (`transform`, `components`,
 * `components.<id>`, `components.<id>.data`; V604: the role is a component, no `actor`) as the
 * output's prefix field (trailing dot), or null.
 */
function prefixFieldOf(p: ScenePath): string | null {
  if (p.length === 1 && (p[0] === 'transform' || p[0] === 'components')) return `${p[0]}.`;
  if (p[0] !== 'components' || typeof p[1] !== 'string') return null;
  if (p.length === 2) return `components.${p[1]}.`;
  if (p.length === 3 && p[2] === 'data') return `components.${p[1]}.data.`;
  return null;
}

/**
 * The script-driven fields among `marks` (what the output unthrottles, script-output.ts
 * `isKeptField`). SA05c / RV02: a mark on an object holding driven fields (a component's whole
 * data, the transform, ...) goes as a prefix field with a trailing dot. `scene` (the Play scene)
 * resolves a component addressed by index to its id.
 */
export function keepFieldsOf(
  marks: readonly KeepMark[],
  scene?: Scene,
): { id: string; field: string }[] {
  const out: { id: string; field: string }[] = [];
  for (const m of marks) {
    const p = idAddressedPath(scene, m.id, m.path);
    const field = prefixFieldOf(p) ?? scriptFieldOfPath(p);
    if (field) out.push({ id: m.id, field });
  }
  return out;
}

/**
 * Mark (`keep` true, default) or unmark (false) a value. Returns the marks after; throws `Error`
 * with the reason when a mark cannot be added (unmarking never throws).
 */
export function setKeepAfterStop(
  store: EditorScene,
  mark: KeepMark,
  keep = true,
  send: (cmd: EngineCommand) => void = () => {},
): readonly KeepMark[] {
  if (keep) {
    const problem = keepProblem(store, mark);
    if (problem) throw new Error(problem);
  }
  const before = store.keeps;
  const after = setKeepEditorScene(store, { id: mark.id, path: [...mark.path] }, keep);
  if (after !== before) send({ type: 'script.keep', fields: keepFieldsOf(after, store.doc.scene) });
  return after;
}
