/**
 * UX3: "Add key here" (right-click menu in Dope / Curves, double-click in Curves). A key point is
 * the frame under the pointer plus what to key there: a Curves curve, or the curves of a Dope row
 * (a compound property row: every channel). The ops are the shape-kept ones of Alt+click / `K`
 * (0033 U4), one undo step. Plain data + functions.
 */
import type { DocOp } from '@render-riff/timeline';
import type { MenuItem } from '../kit';
import type { CurveId, ShownCurve } from './curve-view';
import type { CurvesHit } from './curve-hit';
import { addKeysAtPlayhead, rowKeyTargets, type KeyTarget } from './edit-tracks';
import { shapeKeptKeyOps } from './gesture';
import type { KeyRef } from './gesture-refs';
import type { HitResult } from './view-model-hit';
import type { TimelineAsset } from '@render-riff/timeline';

export type KeyPoint =
  | { kind: 'curve'; curve: CurveId; tick: number }
  | { kind: 'row'; targets: KeyTarget[]; tick: number };

/** The menu item (test id `timeline-keypoint-menu-add`). Paste is left out: there is no key clipboard. */
export const keyPointMenuItems = (): MenuItem[] => [
  { id: 'add', label: 'Add key here', testId: 'timeline-keypoint-menu-add' },
];

/**
 * The key point of a Dope hit: the empty lane of a channel row (its tint) with the pointer's
 * tick. Other rows keep their menus (clip bar, gap); a key has the key menu.
 */
export function keyPointFromDopeHit(asset: TimelineAsset, hit: HitResult): KeyPoint | null {
  if (hit.kind !== 'empty' || !hit.row) return null;
  if (hit.row.hitClips || hit.row.row.kind !== 'channel') return null;
  const targets = rowKeyTargets(asset, hit.row.row);
  return targets.length === 0 ? null : { kind: 'row', targets, tick: hit.tick };
}

/**
 * UX5: the key point of a press on a property row's clip bar (body, edge or ease handle) at pointer
 * tick `tick`: every channel of the row, so "Add key here" works on the compound bar too.
 */
export function keyPointFromClipHit(
  asset: TimelineAsset,
  hit: HitResult,
  tick: number,
): KeyPoint | null {
  if (hit.kind !== 'clip-body' && hit.kind !== 'clip-edge' && hit.kind !== 'ease-handle')
    return null;
  if (hit.row.row.kind !== 'property') return null;
  const targets = rowKeyTargets(asset, hit.row.row);
  return targets.length === 0 ? null : { kind: 'row', targets, tick };
}

/**
 * The key point of a Curves hit at pointer tick `tick`: the curve line under the pointer; on empty
 * space the only visible curve, else the only curve holding selected keys, else (UX5) the shown
 * curve nearest to the pointer (`nearest`, from `nearestCurveAt`), else none.
 */
export function keyPointFromCurvesHit(
  hit: CurvesHit,
  visible: readonly ShownCurve[],
  selection: readonly KeyRef[],
  tick: number,
  nearest: CurveId | null = null,
): KeyPoint | null {
  if (hit.kind === 'curve')
    return {
      kind: 'curve',
      curve: { trackId: hit.curve.trackId, curve: hit.curve.curve },
      tick: hit.tick,
    };
  if (hit.kind !== 'empty') return null;
  let only: CurveId | null = visible.length === 1 ? visible[0]! : null;
  if (!only) {
    const sel = new Map(selection.map((r) => [`${r.trackId}/${r.curve}`, r]));
    if (sel.size === 1) {
      const r = [...sel.values()][0]!;
      if (visible.some((c) => c.trackId === r.trackId && c.curve === r.curve))
        only = { trackId: r.trackId, curve: r.curve };
    }
  }
  if (!only && selection.length === 0) only = nearest;
  return only ? { kind: 'curve', curve: { trackId: only.trackId, curve: only.curve }, tick } : null;
}

export type KeyPointResult =
  { ok: true; ops: DocOp[]; keys: KeyRef[] } | { ok: false; message: string };

/** The ops adding the key(s) of `point` (shape-kept; a key already on that frame adds nothing). */
export function keyPointOps(asset: TimelineAsset, tpf: number, point: KeyPoint): KeyPointResult {
  if (point.kind === 'curve') {
    const r = shapeKeptKeyOps(asset, tpf, point.curve, point.tick);
    return r.ok ? { ok: true, ops: r.ops, keys: [r.key] } : { ok: false, message: r.message };
  }
  const r = addKeysAtPlayhead(asset, tpf, point.targets, point.tick, () => null);
  if (r.keys.length === 0)
    return { ok: false, message: r.problems[0] ?? 'no curve to key at that frame' };
  return { ok: true, ops: r.ops, keys: r.keys };
}
