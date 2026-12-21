/**
 * Timeline panel editing, one drag (TB7b, decision 0029 §1 / §7): a TB6b gesture inside one
 * replace transaction of the document. Every move computes its ops from the drag-start document;
 * only a move whose snapped position changed reaches the document (`docChanged`); a refused move
 * keeps the last valid state and marks the drag invalid. Pointerup commits one undo step, Escape
 * cancels back to the start document and selection. Plain data + functions; the panel calls
 * `moveDrag` at most once per animation frame. The pointer is the Dope tick or a Curves
 * `GestureInput` `{tick, value, mods}`; `modsDrag` re-runs the last pointer when a modifier
 * changes mid-drag (0033 D8).
 */
import type { TimelineAsset } from '@render-riff/timeline';
import {
  beginGesture,
  cancelGesture,
  endGesture,
  moveGesture,
  remodGesture,
  type Gesture,
  type GestureInput,
  type GestureMods,
  type GestureSpec,
  type GestureStep,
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
  pointer: number | GestureInput,
  selection: readonly KeyRef[],
  label: string,
): Drag | null {
  const doc: TimelineAsset | null = target.doc();
  if (!doc) return null;
  const gesture = beginGesture(doc, spec, pointer, selection);
  if (!gesture || !target.begin(label)) return null;
  return { gesture, invalid: false, selection: [...gesture.moving], problem: null };
}

/** The pointer moved; true when the document or the invalid mark changed. */
export function moveDrag(target: EditTarget, d: Drag, pointer: number | GestureInput): boolean {
  return applyStep(target, d, moveGesture(d.gesture, pointer));
}

/** A modifier changed mid-drag; true when the document or the invalid mark changed. */
export function modsDrag(target: EditTarget, d: Drag, mods: GestureMods): boolean {
  return applyStep(target, d, remodGesture(d.gesture, mods));
}

function applyStep(target: EditTarget, d: Drag, step: GestureStep | null): boolean {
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
  d.problem = step.invalid ? (step.message ?? null) : null;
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
