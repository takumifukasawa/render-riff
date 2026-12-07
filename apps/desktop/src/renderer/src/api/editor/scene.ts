/**
 * The editor window's scene methods of the external API (AI03, decision 0021 C): `scene.apply`
 * (one transaction = one undo step, the inspector's validation) and the authored half of
 * `scene.get`. A refusal is RETURNED as an error (busy / invalid + path / cap) and reported in
 * the Console like any refused edit (scene-refusals.ts).
 */
import { applySceneOp, sceneOpsShapeProblem, SceneOpError, type SceneOp } from '@render-riff/scene';
import type { SceneApplyResult, SceneGetResult } from '../../../../shared/api/methods-document';
import { createApiError } from '../../../../shared/api/protocol';
import { appSceneRegistry } from '../../scene/app-registry';
import { scriptDrivenOpIndex } from '../../scripts/script-overrides';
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

/** Which op of the list the applier refuses (the document is back to before them). */
function refusedOpIndex(store: EditorScene, ops: readonly SceneOp[]): number {
  const other = new Set(store.doc.runtime.entities.map((e) => e.id));
  let cur = store.doc.scene;
  for (let i = 0; i < ops.length; i++) {
    try {
      cur = applySceneOp(cur, ops[i]!, {
        reserved: (id) => other.has(id),
        registry: appSceneRegistry,
      }).scene;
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
 */
export function sceneApply(
  rt: EditorSceneRuntime | null,
  params: unknown,
  driven: ScriptDrivenFields = () => [],
): SceneApplyResult {
  const { store, sync } = loaded(rt);
  const { ops, label } = parseSceneApplyParams(params);
  if (editorSceneBusy(store)) {
    reportBusyRefusal(store, label, store.doc.open!.tx);
    throw createApiError('busy', `${label} was not applied: ${BUSY_REASON}`, {
      reason: BUSY_REASON,
    });
  }
  if (playingEditorScene(store)) {
    const i = scriptDrivenOpIndex(ops, driven());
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
    applyEditorScene(store, ops, 'scene', label);
  } catch (e) {
    if (!(e instanceof SceneOpError)) throw e;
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
