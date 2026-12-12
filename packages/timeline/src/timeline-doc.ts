/**
 * Timeline documents on the generic doc ops / history (decision 0029 §1): every edit is applied,
 * then the whole timeline is checked with `validateTimeline`; an edit that would make the timeline
 * invalid is refused and changes nothing. Drag moves (replace transactions) use the incremental
 * `validateTimelineEdit` (same result, re-walks only the changed tracks); their commit runs the
 * full check once.
 */
import {
  applyCheckedDocOps,
  createDocHistory,
  type DocEditError,
  type DocHistory,
} from './doc-history';
import type { DocOp } from './doc-ops';
import type { TimelineAsset } from './types';
import { validateTimeline, validateTimelineEdit, type TimelineError } from './validate';

/** The `DocCheck` for timelines: null when valid, else the validation errors. */
export function checkTimelineDoc(doc: unknown): TimelineError[] | null {
  const v = validateTimeline(doc);
  return v.ok ? null : v.errors;
}

/** The `DocEditCheck` for timelines (drag moves): same result as `checkTimelineDoc(next)`. */
export function checkTimelineEdit(prev: unknown, next: unknown): TimelineError[] | null {
  const v = validateTimelineEdit(prev, next);
  return v.ok ? null : v.errors;
}

export type TimelineOpsResult =
  | { ok: true; timeline: TimelineAsset; ops: DocOp[]; inverse: DocOp[] }
  | { ok: false; error: DocEditError };

/** Apply ops to a timeline and validate the result (no history). */
export function applyTimelineOps(t: TimelineAsset, ops: readonly DocOp[]): TimelineOpsResult {
  const r = applyCheckedDocOps(t, ops, checkTimelineDoc);
  if (!r.ok) return r;
  return { ok: true, timeline: r.doc as TimelineAsset, ops: r.ops, inverse: r.inverse };
}

/** The undo history of one timeline file (200 steps / 64 MB unless given). */
export function createTimelineHistory(
  timeline: TimelineAsset,
  limits: { maxSteps?: number; maxBytes?: number } = {},
): DocHistory {
  return createDocHistory({
    doc: timeline,
    check: checkTimelineDoc,
    checkEdit: checkTimelineEdit,
    ...limits,
  });
}
