/**
 * DA2: a change made outside the undo history (`applySceneDocUntracked`: a renamed project file)
 * carried into the steps already recorded, so that Undo / Redo do not write the value from before
 * it (decision 0016 Q131: a rename is not undone).
 *
 * A recorded op does not say what kind of value it sets (a map file name is just a string), so the
 * steps are walked from the scene as it is now, both ways, and `rewrite` sees whole entities.
 */
import { applySceneOp, cloneJson, isSceneOpError, type SceneOp } from './ops';
import type { SceneDoc, SceneTx, SceneTxEntry } from './history';
import { readEntityPath } from './keep';
import type { Entity, Scene } from './types';

/** An entity with the change made; the same object when it has nothing to change. */
export type EntityRewrite = (e: Entity) => Entity;

type Step = { op: SceneOp; scene: Scene; inverse: SceneOp[] };

/** `op` with what it writes rewritten, applied to `scene` (rewritten already). */
function step(scene: Scene, op: SceneOp, rewrite: EntityRewrite): Step {
  let next = op;
  if (op.op === 'add') {
    const entities = op.entities.map(rewrite);
    if (entities.some((e, i) => e !== op.entities[i])) next = { ...op, entities };
  } else if (op.op === 'set' && op.value !== undefined) {
    const e = applySceneOp(scene, op).scene.entities.find((x) => x.id === op.id)!;
    const to = rewrite(e);
    if (to !== e) next = { ...op, value: cloneJson(readEntityPath(to, op.path).value) };
  }
  return { op: next, ...applySceneOp(scene, next) };
}

type Walked = { entries: SceneTxEntry[]; scene: Scene };

/** The entries of `tx` rewritten, from the scene after it; `scene` = the one before it. */
function rewriteBack(scene: Scene, tx: SceneTx, rewrite: EntityRewrite): Walked {
  let cur = scene;
  const entries = [...tx.entries].reverse().map((e): SceneTxEntry => {
    const inverse = e.inverse.map((op) => {
      const s = step(cur, op, rewrite);
      cur = s.scene;
      return s.op;
    });
    return { op: step(cur, e.op, rewrite).op, inverse };
  });
  return { entries: entries.reverse(), scene: cur };
}

/** The entries of an undone `tx` rewritten, from the scene before it; `scene` = the one after it. */
function rewriteForward(scene: Scene, tx: SceneTx, rewrite: EntityRewrite): Walked {
  let cur = scene;
  const entries = tx.entries.map((e): SceneTxEntry => {
    const s = step(cur, e.op, rewrite);
    cur = s.scene;
    return { op: s.op, inverse: s.inverse };
  });
  return { entries, scene: cur };
}

/** Newest first. A step that does not apply is passed over: undo / redo will drop it. */
function walk(
  scene: Scene,
  steps: readonly SceneTx[],
  rewriteTx: (scene: Scene, tx: SceneTx) => Walked,
): void {
  let cur = scene;
  for (const tx of [...steps].reverse()) {
    try {
      const w = rewriteTx(cur, tx);
      tx.entries = w.entries;
      cur = w.scene;
    } catch (e) {
      if (!isSceneOpError(e)) throw e;
    }
  }
}

/**
 * Carry `rewrite` into the recorded steps (`h`: a `SceneDoc`, or what Play keeps aside) around
 * `scene`, the scene they belong to with the change already made. The scene itself is not touched;
 * an open transaction stays the same object.
 */
export function rewriteSceneHistory(
  scene: Scene,
  h: Pick<SceneDoc, 'undo' | 'redo'> & { open?: SceneDoc['open'] },
  rewrite: EntityRewrite,
): void {
  const done = h.open ? [...h.undo, h.open.tx] : h.undo;
  walk(scene, done, (s, tx) => rewriteBack(s, tx, rewrite));
  walk(scene, h.redo, (s, tx) => rewriteForward(s, tx, rewrite));
}
