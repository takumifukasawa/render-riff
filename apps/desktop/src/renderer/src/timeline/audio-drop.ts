/**
 * The timeline as a drop target for a Project panel audio file (decision 0037 §2.2, D6): dropping
 * `{kind: 'audio', path}` sets (or replaces) the timeline's audio, as one undo step. The plan is the
 * pure `audioDropPlan` (audio-row-model.ts); this is the DOM side, like project-dnd.ts's targets.
 * A drag that is not a Project panel drag is left alone (null); another kind of Project item is
 * refused with a reason (no-drop cursor).
 */
import type { TimelineAsset } from '@render-riff/timeline';
import { endProjectDrag, projectDragOf, type DragLike } from '../project/project-dnd';
import type { EditTarget } from './edit-target';
import { audioDropPlan, type AudioDropPlan } from './audio-row-model';

/** The hovered target's `data-project-drop` mark (the styling hook the other targets use). */
function mark(e: DragLike, value: 'ok' | 'refused' | null): void {
  const el = e.currentTarget;
  if (!(el instanceof HTMLElement)) return;
  if (value === null) delete el.dataset['projectDrop'];
  else el.dataset['projectDrop'] = value;
}

/** dragover / dragenter: allow an audio file, refuse the rest. Null = not a Project panel drag. */
export function overAudioDrop(e: DragLike, asset: TimelineAsset): AudioDropPlan | null {
  const p = projectDragOf(e);
  if (!p) return null;
  const plan = audioDropPlan(p, asset);
  if (plan.ok) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  } else if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
  mark(e, plan.ok ? 'ok' : 'refused');
  return plan;
}

/** dragleave out of the target: drop the mark. */
export function leaveAudioDrop(e: DragLike & { relatedTarget?: EventTarget | null }): void {
  const el = e.currentTarget;
  const to = e.relatedTarget;
  if (el instanceof Node && to instanceof Node && el.contains(to)) return;
  mark(e, null);
}

/**
 * drop: runs the plan as one undo step on `target`. Returns null when it is not a Project panel
 * drag, else `{problem}`: null = done (or nothing to change), else why not.
 */
export function dropAudio(
  e: DragLike,
  asset: TimelineAsset,
  target: EditTarget,
): { problem: string | null; file?: string } | null {
  const p = projectDragOf(e);
  if (!p) return null;
  e.preventDefault();
  endProjectDrag();
  mark(e, null);
  const plan = audioDropPlan(p, asset);
  if (!plan.ok) return { problem: plan.reason };
  return { problem: target.apply(plan.ops, 'Add audio'), file: plan.file };
}
