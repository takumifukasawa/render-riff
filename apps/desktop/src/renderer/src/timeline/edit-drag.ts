/**
 * Timeline panel editing, one drag (TB7b, decision 0029 §1 / §7): a TB6b gesture inside one
 * replace transaction of the document. Every move computes its ops from the drag-start document;
 * only a move whose snapped position changed reaches the document (`docChanged`); a refused move
 * keeps the last valid state and marks the drag invalid. Pointerup commits one undo step, Escape
 * cancels back to the start document and selection. Plain data + functions; the panel calls
 * `moveDrag` at most once per animation frame.
 */
import type { TimelineAsset } from '@render-riff/timeline';
import {
  beginGesture,
  cancelGesture,
  endGesture,
  moveGesture,
  type Gesture,
  type GestureSpec,
  type KeyRef,
} from './gesture';
import type { EditTarget } from './edit-target';

export type Drag = {
  readonly gesture: Gesture;
  /** The pointer is at a position that cannot be applied (the dragged item is marked). */
  invalid: boolean;
  /** The key selection of the last applied position. */
  selection: KeyRef[];
  /** The last refusal of a move (shown while invalid). */
  problem: string | null;
};

/** Start a drag (null: the target is gone, or a transaction is open). */
export function startDrag(
  target: EditTarget,
  spec: GestureSpec,
  pointerTick: number,
  selection: readonly KeyRef[],
  label: string,
): Drag | null {
  const doc: TimelineAsset | null = target.doc();
  if (!doc) return null;
  const gesture = beginGesture(doc, spec, pointerTick, selection);
  if (!gesture || !target.begin(label)) return null;
  return { gesture, invalid: false, selection: [...gesture.moving], problem: null };
}

/** The pointer moved; true when the document or the invalid mark changed. */
export function moveDrag(target: EditTarget, d: Drag, pointerTick: number): boolean {
  const step = moveGesture(d.gesture, pointerTick);
  if (!step) return false;
  if (step.docChanged) {
    const problem = target.replace(step.ops);
    if (problem) {
      d.invalid = true;
      d.problem = problem;
      return true;
    }
    d.selection = step.selection;
  }
  d.invalid = step.invalid;
  d.problem = null;
  return true;
}

/** Pointerup: one undo step. `problem` set: the commit was refused and the start document is back. */
export function endDrag(
  target: EditTarget,
  d: Drag,
): { selection: KeyRef[]; problem: string | null } {
  endGesture(d.gesture);
  const problem = target.commit();
  return problem
    ? { selection: [...d.gesture.startSelection], problem }
    : { selection: d.selection, problem: null };
}

/** Escape (or the pointer capture lost before any move): back to the start document and selection. */
export function cancelDrag(target: EditTarget, d: Drag): KeyRef[] {
  target.cancel();
  return cancelGesture(d.gesture).selection;
}
