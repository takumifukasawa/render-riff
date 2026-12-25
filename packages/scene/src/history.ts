/**
 * The scene document (decision 0014 Q18 / Q31 / Q32): two layers + transactions + undo / redo.
 *
 * - `scene` = the authored layer: edited through transactions, undoable, saved to the scene file.
 * - `runtime` = what behaviours create / destroy at run time: plain ops, never in the history,
 *   never saved, cleared when the scene is (re)loaded. Ids are unique across both layers; runtime
 *   parents are runtime entities for now (attaching to authored entities comes with behaviour-side
 *   create / destroy).
 *
 * A transaction is one undo step (Unity Undo group / UE5 transaction): `beginSceneTx` ...
 * `applySceneDoc` ... `commitSceneTx`. Nested begin / commit pairs fold into the outer one. An
 * apply outside a transaction is its own step. A coalescing transaction (`{ coalesce: true }`, for
 * gizmo / slider drags) keeps one entry per (entity, path): many sets become one op whose inverse
 * is the value before the drag.
 *
 * R412 rule (Unity-like): while a transaction is open (a drag in progress) undo / redo are
 * refused (`undoSceneDoc` / `redoSceneDoc` return null, `canUndoSceneDoc` is false), so the drag
 * stays one step and its cancel still restores. The editor's other edits are refused there too
 * (apps/desktop scene-edits.ts `transact` / `beginValueDrag`).
 *
 * Plain data + functions; the scenes inside are immutable (ops.ts), the doc record is mutated.
 */
import { applySceneOps, cloneSceneOp, isSceneOpError, type SceneOp, type ScenePath } from './ops';
import type { Scene } from './types';
import { emptyScene } from './validate';

export type SceneLayer = 'scene' | 'runtime';

/** One op as recorded: the op and the ops that undo it. */
export interface SceneTxEntry {
  op: SceneOp;
  inverse: SceneOp[];
}
export interface SceneTx {
  label: string;
  entries: SceneTxEntry[];
}

export const DEFAULT_SCENE_HISTORY_LIMIT = 200;

export type SceneDoc = {
  scene: Scene;
  runtime: Scene;
  undo: SceneTx[];
  redo: SceneTx[];
  /** Most undo steps kept (the oldest are dropped). */
  limit: number;
  open: { tx: SceneTx; depth: number; coalesce: boolean } | null;
  /** Bumped on every change of either layer. */
  revision: number;
};

export function createSceneDoc(
  scene: Scene = emptyScene(),
  opts: { limit?: number } = {},
): SceneDoc {
  return {
    scene,
    runtime: emptyScene(),
    undo: [],
    redo: [],
    limit: Math.max(1, opts.limit ?? DEFAULT_SCENE_HISTORY_LIMIT),
    open: null,
    revision: 0,
  };
}

const idsOf = (s: Scene): Set<string> => new Set(s.entities.map((e) => e.id));

function applyLayer(doc: SceneDoc, layer: SceneLayer, ops: readonly SceneOp[]) {
  const other = idsOf(layer === 'scene' ? doc.runtime : doc.scene);
  const r = applySceneOps(layer === 'scene' ? doc.scene : doc.runtime, ops, {
    reserved: (id) => other.has(id),
  });
  if (layer === 'scene') doc.scene = r.scene;
  else doc.runtime = r.scene;
  doc.revision++;
  return r;
}

export function beginSceneTx(
  doc: SceneDoc,
  label: string,
  opts: { coalesce?: boolean } = {},
): void {
  if (doc.open) {
    doc.open.depth++;
    if (opts.coalesce) doc.open.coalesce = true;
    return;
  }
  doc.open = { tx: { label, entries: [] }, depth: 1, coalesce: opts.coalesce === true };
}

const overlaps = (a: ScenePath, b: ScenePath): boolean => {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
};
const samePath = (a: ScenePath, b: ScenePath) => a.length === b.length && overlaps(a, b);

/**
 * Record `entry` in a coalescing transaction: a set to the same (id, path) as an earlier set,
 * with only sets on other ids / non-overlapping paths in between (they commute), replaces that
 * set's value and keeps its inverse (the value before the first set).
 */
function recordCoalesced(entries: SceneTxEntry[], entry: SceneTxEntry): void {
  const op = entry.op;
  if (op.op === 'set') {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]!.op;
      if (e.op !== 'set') break;
      if (e.id === op.id && samePath(e.path, op.path)) {
        entries[i] = { op, inverse: entries[i]!.inverse };
        return;
      }
      if (e.id === op.id && overlaps(e.path, op.path)) break;
    }
  }
  entries.push(entry);
}

/**
 * Apply ops to a layer, all or nothing (throws `SceneOpError`, nothing changes). Scene-layer ops
 * join the open transaction, or form one step of their own. Returns the ops as applied (copies:
 * what the output window gets).
 */
export function applySceneDoc(
  doc: SceneDoc,
  ops: SceneOp | readonly SceneOp[],
  layer: SceneLayer = 'scene',
  label = 'Edit',
): SceneOp[] {
  const list = (Array.isArray(ops) ? ops : [ops as SceneOp]).map(cloneSceneOp);
  if (list.length === 0) return [];
  const r = applyLayer(doc, layer, list);
  if (layer === 'runtime') return list;
  if (doc.open) {
    const { tx, coalesce } = doc.open;
    for (const e of r.entries) {
      if (coalesce) recordCoalesced(tx.entries, e);
      else tx.entries.push(e);
    }
  } else pushUndo(doc, { label, entries: r.entries });
  return list;
}

/**
 * Apply scene-layer ops that stay OUT of the undo history (PB07, decision 0016 Q131: a Project
 * panel Rename rewrites references; Undo does not revert them, like UE5). All or nothing (throws
 * `SceneOpError`, nothing changes); the undo / redo stacks are not touched (a change that must
 * reach the recorded steps too: `rewriteSceneHistory`, history-rewrite.ts). Refused while a
 * transaction is open (the caller checks `doc.open` first). Returns the ops as applied.
 */
export function applySceneDocUntracked(doc: SceneDoc, ops: readonly SceneOp[]): SceneOp[] {
  if (doc.open) throw new Error('applySceneDocUntracked: a transaction is open');
  const list = ops.map(cloneSceneOp);
  if (list.length === 0) return [];
  applyLayer(doc, 'scene', list);
  return list;
}

function pushUndo(doc: SceneDoc, tx: SceneTx): void {
  doc.undo.push(tx);
  if (doc.undo.length > doc.limit) doc.undo.splice(0, doc.undo.length - doc.limit);
  doc.redo = [];
}

/** Close the open transaction (the outermost commit records it). Returns it when recorded. */
export function commitSceneTx(doc: SceneDoc): SceneTx | null {
  const open = doc.open;
  if (!open) return null;
  if (--open.depth > 0) return null;
  doc.open = null;
  if (open.tx.entries.length === 0) return null;
  pushUndo(doc, open.tx);
  return open.tx;
}

/** Roll the open transaction back (all nesting levels). Returns the ops applied to undo it. */
export function cancelSceneTx(doc: SceneDoc): SceneOp[] {
  const open = doc.open;
  if (!open) return [];
  doc.open = null;
  const ops = inverseOf(open.tx);
  if (ops.length > 0) applyLayer(doc, 'scene', ops);
  return ops;
}

const inverseOf = (tx: SceneTx): SceneOp[] =>
  tx.entries
    .slice()
    .reverse()
    .flatMap((e) => e.inverse);

export const canUndoSceneDoc = (doc: SceneDoc): boolean => doc.undo.length > 0 && !doc.open;
export const canRedoSceneDoc = (doc: SceneDoc): boolean => doc.redo.length > 0 && !doc.open;

/** Told of a step that no longer applies (`reason`: the op applier's message). */
export type SceneStepDropped = (tx: SceneTx, reason: string) => void;

/**
 * DA2: applies `ops` of a step just taken off its stack, all or nothing. A step the scene no longer
 * takes (a script's prop got a smaller range, a rewrite outside the history) stays off the stack:
 * put back, it would keep the older steps out of reach. Null then.
 */
function applyStep(
  doc: SceneDoc,
  tx: SceneTx,
  ops: readonly SceneOp[],
  stack: SceneTx[],
  onDrop: SceneStepDropped | undefined,
): ReturnType<typeof applyLayer> | null {
  try {
    return applyLayer(doc, 'scene', ops);
  } catch (e) {
    if (!isSceneOpError(e)) {
      stack.push(tx);
      throw e;
    }
    onDrop?.(tx, e.message);
    return null;
  }
}

/**
 * Undo the last step. Returns the ops applied (for the output window), or null when there is
 * nothing to undo or a transaction is open (R412: a drag in progress is not interrupted). A step
 * that no longer applies is dropped (`onDrop`, null): the next undo takes the one below it.
 */
export function undoSceneDoc(doc: SceneDoc, onDrop?: SceneStepDropped): SceneOp[] | null {
  if (doc.open) return null;
  const tx = doc.undo.pop();
  if (!tx) return null;
  const ops = inverseOf(tx);
  if (!applyStep(doc, tx, ops, doc.undo, onDrop)) return null;
  doc.redo.push(tx);
  return ops;
}

/**
 * Redo the last undone step. Returns the ops applied, or null (nothing to redo / a tx is open / the
 * step no longer applies and was dropped, as in `undoSceneDoc`).
 */
export function redoSceneDoc(doc: SceneDoc, onDrop?: SceneStepDropped): SceneOp[] | null {
  if (doc.open) return null;
  const tx = doc.redo.pop();
  if (!tx) return null;
  const ops = tx.entries.map((e) => e.op);
  const r = applyStep(doc, tx, ops, doc.redo, onDrop);
  if (!r) return null;
  // fresh inverses (the same as before for a deterministic history; recomputed to be safe)
  doc.undo.push({ label: tx.label, entries: r.entries });
  if (doc.undo.length > doc.limit) doc.undo.splice(0, doc.undo.length - doc.limit);
  return ops;
}

/** Replace the authored scene (load / reload): history and the runtime layer are cleared. */
export function loadSceneDoc(doc: SceneDoc, scene: Scene): void {
  doc.scene = scene;
  doc.runtime = emptyScene();
  doc.undo = [];
  doc.redo = [];
  doc.open = null;
  doc.revision++;
}

/** Empty the runtime layer (what a scene reload does to it). */
export function clearRuntimeSceneDoc(doc: SceneDoc): void {
  if (doc.runtime.entities.length === 0) return;
  doc.runtime = emptyScene();
  doc.revision++;
}

/**
 * P404 (decision 0015 Q110-Q112): what Play keeps aside. The authored scene (immutable, so the
 * Play scene is a copy-on-write of it: an op makes new objects and never touches this one) and
 * the Edit session's undo / redo stacks.
 */
export type ScenePlayState = {
  readonly authored: Scene;
  readonly undo: SceneTx[];
  readonly redo: SceneTx[];
};

/**
 * Enter Play: edits from now on are a temporary override of the authored scene (the doc's `scene`
 * starts as the authored one and diverges with each op), the undo history covers only Play-time
 * edits, the runtime layer starts empty. An open transaction is cancelled first (its ops are
 * rolled back: a drag does not cross into Play). Returns what `endPlaySceneDoc` restores.
 */
export function beginPlaySceneDoc(doc: SceneDoc): ScenePlayState {
  cancelSceneTx(doc);
  const play: ScenePlayState = { authored: doc.scene, undo: doc.undo, redo: doc.redo };
  doc.undo = [];
  doc.redo = [];
  doc.runtime = emptyScene();
  doc.revision++;
  return play;
}

/**
 * Stop: the override, the runtime layer and the Play-time history are discarded; the authored
 * scene and the Edit history come back as they were when Play began.
 */
export function endPlaySceneDoc(doc: SceneDoc, play: ScenePlayState): void {
  // an open transaction is cancelled: it edited the override, which is dropped with it (no
  // rollback needed). A drag that keeps going sees its transaction gone and edits nothing more
  // (apps/desktop scene-edits.ts `beginValueDrag`).
  doc.open = null;
  doc.scene = play.authored;
  doc.runtime = emptyScene();
  doc.undo = play.undo;
  doc.redo = play.redo;
  doc.revision++;
}

/**
 * RV02: join a Play that is already running elsewhere (the editor reloaded while the output plays):
 * Play begins over the current (authored) scene as with `beginPlaySceneDoc`, then the override and
 * the runtime layer the running world has become the doc's layers (no undo step: Play-time history
 * starts empty, as after any Play). Returns what `endPlaySceneDoc` restores.
 */
export function adoptPlaySceneDoc(doc: SceneDoc, scene: Scene, runtime: Scene): ScenePlayState {
  const play = beginPlaySceneDoc(doc);
  doc.scene = scene;
  doc.runtime = runtime;
  doc.revision++;
  return play;
}
