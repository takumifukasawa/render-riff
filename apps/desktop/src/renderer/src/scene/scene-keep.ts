/**
 * EDITOR window (SA07, decision 0022 C "Keep this value", decision 0023): "Keep after Stop" on
 * one value during Play. The inspector's row button, the command `scene.keepAfterStop` and the
 * API method `scene.keep` all end here. A mark is an entity id + a scene path; on Stop the store
 * writes the marked values to the authored scene (scene-store.ts `endPlayEditorScene`). A mark on
 * a script-driven field (`transform.t|r|s`, `actor.data.<key>`, SA05c `components.<id>.data.<key>`
 * or a component's whole data) is also told to the output
 * (`script.keep`) so that field's value reaches the editor unthrottled: the value at Stop is the
 * last frame's, not up to 100 ms old.
 *
 * Plain data + functions.
 */
import { readEntityPath, type KeepMark } from '@render-riff/scene';
import type { EngineCommand } from '../host/protocol';
import { scriptFieldOfPath } from '../scripts/script-overrides';
import { playingEditorScene, setKeepEditorScene, type EditorScene } from './scene-store';

/** Why `mark` cannot be kept now (plain words), or null. */
export function keepProblem(store: EditorScene, mark: KeepMark): string | null {
  if (!playingEditorScene(store)) return 'Keep after Stop works during Play only';
  if (!Array.isArray(mark.path) || mark.path.length === 0) return 'path must not be empty';
  if (mark.path[0] === 'id' || mark.path[0] === 'parent')
    return `${String(mark.path[0])} cannot be kept`;
  const e = store.doc.scene.entities.find((x) => x.id === mark.id);
  if (!e) return `no entity ${mark.id} in the scene`;
  if (!readEntityPath(e, mark.path).found)
    return `${mark.id} has no value at ${mark.path.join('.')}`;
  return null;
}

/**
 * The script-driven fields among `marks` (what the output unthrottles). SA05c: a component's whole
 * data (its summary row) goes as `components.<id>.data` (every prop of it).
 */
export function keepFieldsOf(marks: readonly KeepMark[]): { id: string; field: string }[] {
  const out: { id: string; field: string }[] = [];
  for (const m of marks) {
    const p = m.path;
    const field =
      p.length === 3 && p[0] === 'components' && typeof p[1] === 'string' && p[2] === 'data'
        ? `components.${p[1]}.data`
        : scriptFieldOfPath(p);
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
  if (after !== before) send({ type: 'script.keep', fields: keepFieldsOf(after) });
  return after;
}
