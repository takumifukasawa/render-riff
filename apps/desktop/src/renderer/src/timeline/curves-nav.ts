/**
 * Curves view navigation (CE5a, decision 0033 D7 / D9): pure helpers of the panel. The wheel rules
 * (value scroll / zoom, time scroll / zoom), the value range moves, the selection on entering
 * Curves and the previous / next key.
 */
import type { TimelineAsset } from '@render-riff/timeline';
import {
  curveInstances,
  isFirstCycleKey,
  keyTickOf,
  numberCurveIds,
  type CurveId,
} from './curve-view';
import type { PanelSelection } from './edit-selection';
import { ZOOM_PER_100, type WheelInput } from './panel-model';

/** The value axis of the Curves canvas (`CurvesScale` minus the shared time viewport). */
export type ValueRange = { readonly valueTop: number; readonly pxPerValue: number };

export const MIN_PX_PER_VALUE = 1e-4;
export const MAX_PX_PER_VALUE = 1e6;

export type CurvesWheelAction =
  | { kind: 'zoom-time'; factor: number }
  | { kind: 'zoom-value'; factor: number }
  | { kind: 'scroll'; dx: number; dy: number };

/**
 * Wheel on the Curves canvas. Alt zooms the value axis (also as Alt+pinch: a pinch arrives as a
 * ctrl wheel), Mod / pinch zooms time, Shift scrolls time with the dominant delta, else dx scrolls
 * time and dy scrolls the value (mouse wheel = value scroll, trackpad = both).
 */
export function curvesWheelAction(e: WheelInput & { altKey: boolean }): CurvesWheelAction {
  const d = Math.max(-300, Math.min(300, e.deltaY));
  const factor = Math.pow(ZOOM_PER_100, -d / 100);
  if (e.altKey) return { kind: 'zoom-value', factor };
  if (e.ctrlKey || e.metaKey) return { kind: 'zoom-time', factor };
  if (e.shiftKey) return { kind: 'scroll', dx: e.deltaX || e.deltaY, dy: 0 };
  return { kind: 'scroll', dx: e.deltaX, dy: e.deltaY };
}

/** Zoom the value axis around the value under pixel row `anchorY`. */
export function zoomValueAround(r: ValueRange, factor: number, anchorY: number): ValueRange {
  const pxPerValue = Math.min(MAX_PX_PER_VALUE, Math.max(MIN_PX_PER_VALUE, r.pxPerValue * factor));
  const anchorValue = r.valueTop - anchorY / r.pxPerValue;
  return { valueTop: anchorValue + anchorY / pxPerValue, pxPerValue };
}

/** Move the window `dyPx` down (positive: toward lower values). */
export const panValueByPx = (r: ValueRange, dyPx: number): ValueRange => ({
  valueTop: r.valueTop - dyPx / r.pxPerValue,
  pxPerValue: r.pxPerValue,
});

/** -1.2 .. 1.2 in a canvas `heightPx` tall (no curve to frame). */
export function defaultValueRange(heightPx: number): ValueRange {
  return { valueTop: 1.2, pxPerValue: Math.max(1, heightPx) / 2.4 };
}

/** Entering Curves drops the clip selection (0033 D7); the key selection stays. */
export const enterCurvesSelection = (s: PanelSelection): PanelSelection =>
  s.clips.length === 0 ? s : { keys: s.keys, clips: [] };

/**
 * The previous (`delta` < 0) / next (> 0) key tick (absolute) of `curves` relative to `from`
 * (null `curves`: every number curve). Null when there is none. `tpf` sets the tolerance so a
 * playhead resting on a key does not find that key again. LS2b: keys of a clip with speed / loop
 * sit at `start + u / speed` rounded to the nearest tick; only first-cycle keys count (no ghosts).
 */
export function goToKeyTick(
  asset: TimelineAsset,
  curves: readonly CurveId[] | null,
  from: number,
  delta: number,
  tpf: number,
): number | null {
  // keys of a fast clip can sit a few ticks apart: the tolerance stays under half a tick (LSR)
  const eps = Math.min(tpf * 0.01, 0.25);
  let best: number | null = null;
  for (const id of curves ?? numberCurveIds(asset))
    for (const inst of curveInstances(asset, id))
      for (const k of inst.keys) {
        if (!isFirstCycleKey(inst, k.tick)) continue;
        const t = Math.round(keyTickOf(inst, k.tick));
        if (delta > 0) {
          if (t > from + eps && (best === null || t < best)) best = t;
        } else if (t < from - eps && (best === null || t > best)) best = t;
      }
  return best;
}
