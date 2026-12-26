/**
 * The editor window's scene methods of the external API (AI03, decision 0021 C): `scene.apply`
 * (one transaction = one undo step, the inspector's validation) and the authored half of
 * `scene.get`. A refusal is RETURNED as an error (busy / invalid + path / cap) and reported in
 * the Console like any refused edit (scene-refusals.ts).
 */
import {
  applySceneOp,
  changingSceneOps,
  sceneOpsShapeProblem,
  isSceneOpError,
  withMaterialColors,
  type KeepMark,
  type SceneOp,
  type SceneOpOptions,
  type ScenePath,
} from '@render-riff/scene';
import type { EngineCommand } from '../../host/protocol';
import type {
  SceneApplyResult,
  SceneGetResult,
  SceneKeepResult,
} from '../../../../shared/api/methods-document';
import { createApiError } from '../../../../shared/api/protocol';
import { appSceneRegistry } from '../../scene/app-registry';
import { keepProblem, setKeepAfterStop } from '../../scene/scene-keep';
import { idAddressedPath, scriptDrivenOpIndex } from '../../scripts/script-overrides';
import type { EditorSceneRuntime } from '../../scene/scene-boot';
import {
  BUSY_REASON,
  reportBusyRefusal,
  reportOpRefusal,
  clearSceneRefusal,
} from '../../scene/scene-refusals';
import {
  applyEditorScene,
  authoredEditorScene,
  editorSceneBusy,
  playingEditorScene,
  type EditorScene,
} from '../../scene/scene-store';

export const DEFAULT_API_EDIT_LABEL = 'API edit';

/** D24: the method that keys a timeline-held field (the `timeline-driven` refusal's `data.hint`). */
export const TIMELINE_DRIVEN_HINT = 'timeline.apply';
/** 0032 D13: the command named first (`data.command`, run with `commands.run`). */
export const TIMELINE_DRIVEN_COMMAND = 'timeline.keyField';

function loaded(rt: EditorSceneRuntime | null): EditorSceneRuntime {
  if (!rt) throw createApiError('noEditor', 'the scene is not loaded yet');
  return rt;
}

/** `scene.get {layer: 'authored'}`: the saved scene (the Play override's base while playing). */
export function sceneGetAuthored(rt: EditorSceneRuntime | null): SceneGetResult {
  const r = loaded(rt);
  return {
    layer: 'authored',
    seq: r.sync.seq,
    name: r.store.name,
    scene: authoredEditorScene(r.store),
    playing: playingEditorScene(r.store),
  };
}

/** Params of `scene.apply` from outside; throws `invalid` + `data.path`. */
export function parseSceneApplyParams(params: unknown): { ops: SceneOp[]; label: string } {
  const p = (typeof params === 'object' && params !== null ? params : {}) as Record<
    string,
    unknown
  >;
  const problem = sceneOpsShapeProblem(p['ops']);
  if (problem) throw createApiError('invalid', problem.message, { path: problem.path });
  const label = p['label'];
  if (label !== undefined && (typeof label !== 'string' || label.trim() === ''))
    throw createApiError('invalid', 'label must be a non-empty string', { path: ['label'] });
  return {
    ops: p['ops'] as SceneOp[],
    label: typeof label === 'string' ? label : DEFAULT_API_EDIT_LABEL,
  };
}

/** What the applier knows besides the scene (scene-store.ts applies with the same). */
function opOptions(store: EditorScene): SceneOpOptions {
  const other = new Set(store.doc.runtime.entities.map((e) => e.id));
  return { reserved: (id) => other.has(id), registry: appSceneRegistry };
}

/** Which op of the list the applier refuses (the document is back to before them). */
function refusedOpIndex(store: EditorScene, ops: readonly SceneOp[]): number {
  const opts = opOptions(store);
  let cur = store.doc.scene;
  for (let i = 0; i < ops.length; i++) {
    try {
      cur = applySceneOp(cur, ops[i]!, opts).scene;
    } catch {
      return i;
    }
  }
  return 0;
}

/** SA05: which fields the scripts write now (the output's `script.overrides` entities). */
export type ScriptDrivenFields = () => readonly { id: string; fields: readonly string[] }[];

/**
 * `scene.apply`: all ops as ONE undo step; refusals come back as ApiErrors. SA05 (decision 0023):
 * during Play a `set` of a field a script writes (`driven`) is refused with `invalid`
 * (`data.path` = the op, `data.refusal: 'script-driven'`); nothing of the list applies.
 * TL11 (0028 §5): the same for a field the timeline layer holds (`timelineDriven`; Play and Edit
 * Preview), `data.refusal: 'timeline-driven'`. Decision 0031 D24: the API never records (Record
 * mode is the editor UI's): the refusal stays with Record on, and `data.hint: 'timeline.apply'`
 * names the way to key the field; 0032 D13 names `data.command: 'timeline.keyField'` (with
 * `data.commandArgs` {entity, path, director?}: the director holding the field when known; run through `commands.run`) first.
 */
export function sceneApply(
  rt: EditorSceneRuntime | null,
  params: unknown,
  driven: ScriptDrivenFields = () => [],
  timelineDriven: ScriptDrivenFields = () => [],
  holdingDirector: (entity: string, path: ScenePath) => string | undefined = () => undefined,
): SceneApplyResult {
  const { store, sync } = loaded(rt);
  const { ops, label } = parseSceneApplyParams(params);
  if (editorSceneBusy(store)) {
    reportBusyRefusal(store, label, store.doc.open!.tx);
    throw createApiError('busy', `${label} was not applied: ${BUSY_REASON}`, {
      reason: BUSY_REASON,
    });
  }
  const held = scriptDrivenOpIndex(ops, timelineDriven(), store.doc.scene);
  if (held >= 0) {
    const op = ops[held] as Extract<SceneOp, { op: 'set' }>;
    const director = holdingDirector(op.id, op.path);
    const detail = `${op.id} ${op.path.join('.')} is driven by the timeline (read-only while it holds the field; key it with commands.run ${TIMELINE_DRIVEN_COMMAND} {entity, path, value?}, or edit the timeline with ${TIMELINE_DRIVEN_HINT})`;
    reportOpRefusal(store, label, detail, op.id);
    throw createApiError('invalid', `${label} was not applied: ${detail}`, {
      path: ['ops', held],
      refusal: 'timeline-driven',
      hint: TIMELINE_DRIVEN_HINT,
      command: TIMELINE_DRIVEN_COMMAND,
      commandArgs: {
        entity: op.id,
        path: op.path,
        ...(director === undefined ? {} : { director }),
      },
      detail,
    });
  }
  if (playingEditorScene(store)) {
    const i = scriptDrivenOpIndex(ops, driven(), store.doc.scene);
    if (i >= 0) {
      const op = ops[i] as Extract<SceneOp, { op: 'set' }>;
      const detail = `${op.id} ${op.path.join('.')} is driven by a script (read-only in Play)`;
      reportOpRefusal(store, label, detail, op.id);
      throw createApiError('invalid', `${label} was not applied: ${detail}`, {
        path: ['ops', i],
        refusal: 'script-driven',
        detail,
      });
    }
  }
  try {
    // AF1: sets that change nothing are left out; nothing left = success without an undo step
    // M4S: the first material of an SDF object takes a colour that is still the default off
    const all = withMaterialColors(store.doc.scene, ops);
    const changing = changingSceneOps(store.doc.scene, all, opOptions(store));
    if (changing.length > 0) applyEditorScene(store, changing, 'scene', label);
  } catch (e) {
    if (!isSceneOpError(e)) throw e;
    const r = reportOpRefusal(store, label, e.message, null);
    throw createApiError('invalid', `${label} was not applied: ${r.reason}`, {
      path: ['ops', refusedOpIndex(store, ops)],
      // 'sdf-map-cap' for the SDF map file cap, else 'invalid'
      refusal: r.kind,
      detail: e.message,
    });
  }
  clearSceneRefusal(store, null);
  return { seq: sync.seq, discardedOnStop: playingEditorScene(store) };
}

/**
 * SA07 `scene.keep {id, path, keep?}`: mark (default) or unmark a value to be written to the
 * authored scene when Play stops (the inspector's "Keep after Stop"; one undo step on Stop).
 * Play only; to mark, the entity and path must exist in the Play scene. A component addressed by
 * index is held by its id, so either way of writing the path finds the mark (AF1). Returns the
 * marks now held.
 */
export function sceneKeep(
  rt: EditorSceneRuntime | null,
  params: unknown,
  send: (cmd: EngineCommand) => void = () => {},
): SceneKeepResult {
  const { store } = loaded(rt);
  const p = (typeof params === 'object' && params !== null ? params : {}) as Record<
    string,
    unknown
  >;
  const id = p['id'];
  if (typeof id !== 'string' || id === '')
    throw createApiError('invalid', 'id must be a non-empty string', { path: ['id'] });
  const path = p['path'];
  if (
    !Array.isArray(path) ||
    path.length === 0 ||
    !path.every((k) => typeof k === 'string' || (typeof k === 'number' && Number.isInteger(k)))
  )
    throw createApiError('invalid', 'path must be a non-empty list of keys / indices', {
      path: ['path'],
    });
  const keep = p['keep'];
  if (keep !== undefined && typeof keep !== 'boolean')
    throw createApiError('invalid', 'keep must be a boolean', { path: ['keep'] });
  const mark: KeepMark = {
    id,
    path: idAddressedPath(store.doc.scene, id, path as KeepMark['path']),
  };
  // unmarking needs Play too, but not the value (it may be gone since)
  const problem = keep !== false || !playingEditorScene(store) ? keepProblem(store, mark) : null;
  if (problem) throw createApiError('invalid', problem, { path: ['path'], refusal: 'keep' });
  const keeps = setKeepAfterStop(store, mark, keep !== false, send);
  return { keeps: keeps.map((m) => ({ id: m.id, path: [...m.path] })) };
}
