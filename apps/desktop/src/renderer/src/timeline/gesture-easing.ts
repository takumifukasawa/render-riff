/**
 * Custom easing editor gestures (EE2a): press / drag / release -> EE1 ops (`easing-edit.ts`), as
 * pure functions over a view box. Press: a key or handle starts a drag, a click on the curve with
 * Alt (or a double-click) adds a key. Delete removes the selected inner key. Drags are computed
 * from the asset at press time (like `gesture-curves.ts`), so each move replaces the last.
 */
import {
  addEasingKeyOps,
  deleteEasingKeyOps,
  moveEasingKeyOps,
  setEasingTangentOps,
  type DocOp,
  type EasingEditResult,
  type HandleSide,
  type TimelineAsset,
} from '@render-riff/timeline';
import type { GestureMods } from './gesture-curves';
import { EASING_HANDLE_MAX_SCREEN_SLOPE, easingValueSlope, hitEasing } from './easing-hit';
import { easingX, easingY, xToEasing, yToEasing, type EasingView } from './easing-view';

export type EasingPointer = {
  readonly px: number;
  readonly py: number;
  readonly mods: GestureMods;
};

/** What a press started. */
export type EasingGesture =
  | { kind: 'key'; name: string; index: number }
  | { kind: 'handle'; name: string; index: number; side: HandleSide };

export type EasingPress = {
  /** Key to select after the press (null: keep none selected). */
  select: number | null;
  /** Ops applied at once (a new key). */
  ops: DocOp[];
  /** The drag the press started, if any. */
  gesture: EasingGesture | null;
  /** The refusal of a press that tried to edit (too many keys ...). */
  refused: string | null;
};

const NONE: EasingPress = { select: null, ops: [], gesture: null, refused: null };

/**
 * Press at (px, py). `clicks` = 1 or 2 (double-click). On a key / handle: select and start a drag.
 * On the curve: Alt+click or double-click adds a key (value on the curve, `user` tangent = slope
 * there), selects it and starts its drag (`select` = its index in the asset after `ops`).
 * Elsewhere: clears the selection.
 */
export function easingPress(
  asset: TimelineAsset,
  name: string,
  view: EasingView,
  p: EasingPointer,
  selected: number | null,
  clicks = 1,
): EasingPress {
  const easing = asset.easings?.[name];
  if (!easing) return NONE;
  const hit = hitEasing(easing, view, p.px, p.py, selected);
  if (!hit) return NONE;
  if (hit.kind === 'handle')
    return {
      ...NONE,
      select: hit.index,
      gesture: { kind: 'handle', name, index: hit.index, side: hit.side },
    };
  if (hit.kind === 'key')
    return { ...NONE, select: hit.index, gesture: { kind: 'key', name, index: hit.index } };
  if (!(p.mods.alt || clicks >= 2)) return NONE;
  const r = addEasingKeyOps(asset, name, hit.x, hit.y);
  if (!r.ok) return { ...NONE, refused: r.reason };
  return {
    select: r.index,
    ops: r.ops,
    gesture: { kind: 'key', name, index: r.index },
    refused: null,
  };
}

export type EasingDragResult = {
  ops: DocOp[];
  /** The key's x after snapping (key drags) or the slope (handle drags). */
  x?: number;
  slope?: number;
  /** The pointer is beyond what applies (a clamped x, a steepest-slope handle). */
  clamped: boolean;
} | null;

/**
 * The ops of a drag at the pointer, from `start` (the asset the drag began on, after the press's
 * own ops). Key: moves to the pointer (x snaps / clamps in EE1; end keys do not move). Handle:
 * sets the slope from the pointer, Alt breaks the tangent (one side), else both sides.
 */
export function easingDragOps(
  start: TimelineAsset,
  g: EasingGesture,
  view: EasingView,
  p: EasingPointer,
): EasingDragResult {
  const easing = start.easings?.[g.name];
  const key = easing?.keys[g.index];
  if (!easing || !key) return null;
  if (g.kind === 'key') {
    const n = easing.keys.length;
    if (g.index === 0 || g.index === n - 1) return { ops: [], clamped: true };
    let x = xToEasing(view, p.px);
    let y = yToEasing(view, p.py);
    if (p.mods.shift) {
      // lock the dominant axis against the key's own position
      const dx = Math.abs(p.px - easingX(view, key.x));
      const dy = Math.abs(p.py - easingY(view, key.y));
      if (dx >= dy) y = key.y;
      else x = key.x;
    }
    const r = moveEasingKeyOps(start, g.name, g.index, x, y);
    if (!r.ok) return { ops: [], clamped: true };
    return { ops: r.ops, x: r.x, clamped: r.x !== x };
  }
  const dir = g.side === 'out' ? 1 : -1;
  let clamped = false;
  let dx = p.px - easingX(view, key.x);
  if (dx * dir < 1) {
    dx = dir;
    clamped = true;
  }
  let m = (p.py - easingY(view, key.y)) / dx; // screen slope, y down
  if (Math.abs(m) > EASING_HANDLE_MAX_SCREEN_SLOPE) {
    m = Math.sign(m) * EASING_HANDLE_MAX_SCREEN_SLOPE;
    clamped = true;
  }
  const raw = easingValueSlope(view, m);
  const slope = Math.round(raw * 1e6) / 1e6 + 0; // + 0: no -0
  const r = setEasingTangentOps(start, g.name, g.index, p.mods.alt ? g.side : 'both', slope);
  if (!r.ok) return null;
  return { ops: r.ops, slope, clamped };
}

/** Delete the selected inner key (the end keys stay: a refusal). */
export function easingDeleteSelectedOps(
  asset: TimelineAsset,
  name: string,
  selected: number | null,
): EasingEditResult {
  if (selected === null) return { ok: false, reason: 'no-key', message: 'no key is selected' };
  return deleteEasingKeyOps(asset, name, selected);
}

/** After a delete the selection moves to the previous key (an inner key always exists before). */
export const selectionAfterDelete = (selected: number): number => Math.max(0, selected - 1);
