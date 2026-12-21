/**
 * CE5b (decision 0033 D3 / D4 / D6 / D7 / D10): what a press in the Curves view does, the drag
 * readout and the dimmed track-list rows. Plain data + functions; `use-lane-edit.ts` runs the
 * plans through the same replace transaction as the Dope sheet.
 *
 * - A press resolves through `hitCurves` (CE3): a handle of a selected key drags the tangent; a key
 *   selects (click / Shift add / Mod toggle) and drags the selected keys in time and value; Alt on
 *   a curve line adds a shape-kept key (U4); anything else starts a box select in time x value.
 * - The readout names what the drag changes: the anchor key's frame and value, or the handle's
 *   slope (value per second, the unit of 0033 D12, as the file stores it).
 */
import { timelineTicksOf, type TimelineAsset } from '@render-riff/timeline';
import { gridStep } from './curve-draw';
import type { CurvesHit } from './curve-hit';
import {
  isNumberCurveId,
  valueToY,
  type CurveId,
  type CurvesScale,
  type ShownCurve,
} from './curve-view';
import type { Drag } from './edit-drag';
import {
  clickKeySelection,
  resolveKeyRef,
  sameKeyRef,
  type GestureMods,
  type GestureSpec,
  type KeyRef,
} from './gesture';
import { frameLabel } from './panel-model';
import type { Row } from './view-model-rows';

/**
 * The value step a Curves key drag applies in (D3: half the detail row's value step, 0.01, so a
 * move below it applies nothing).
 */
export const CURVE_VALUE_QUANTUM = 0.005;
/** Decimals of a value in the readout (multiples of the quantum). */
const VALUE_DECIMALS = 3;

export type CurvesPressPlan =
  /** Select `selection`, then drag with `spec` (`selection` is what the gesture moves). */
  | { kind: 'drag'; spec: GestureSpec; selection: KeyRef[]; label: string }
  /** Select only (Mod toggled the pressed key off). */
  | { kind: 'select'; selection: KeyRef[] }
  /** Alt+click on a curve: a shape-kept key at the nearest frame. */
  | { kind: 'insert'; curve: CurveId; tick: number }
  /** A box select from the press point; `base` is the selection it adds to / toggles in. */
  | { kind: 'box'; base: KeyRef[] };

/** What a press with `hit` does (the scale is frozen into the drag at pointerdown). */
export function planCurvesPress(
  hit: CurvesHit,
  selection: readonly KeyRef[],
  mods: GestureMods,
  scale: CurvesScale,
): CurvesPressPlan {
  const dragScale = { pxPerTick: scale.pxPerTick, pxPerValue: scale.pxPerValue };
  switch (hit.kind) {
    case 'handle':
      return {
        kind: 'drag',
        spec: { kind: 'curve-handle', key: hit.key, side: hit.side, scale: dragScale },
        selection: [...selection],
        label: 'Tangent',
      };
    case 'key': {
      const next = clickKeySelection(selection, hit.key, mods);
      if (!next.some((r) => sameKeyRef(r, hit.key))) return { kind: 'select', selection: next };
      return {
        kind: 'drag',
        spec: {
          kind: 'curve-key-move',
          anchor: hit.key,
          scale: dragScale,
          valueQuantum: CURVE_VALUE_QUANTUM,
          // Mod snaps to the value grid drawn behind the curves
          valueGrid: gridStep(scale.pxPerValue),
        },
        selection: next,
        label: 'Move keys',
      };
    }
    case 'curve':
      if (mods.alt)
        return {
          kind: 'insert',
          curve: { trackId: hit.curve.trackId, curve: hit.curve.curve },
          tick: hit.tick,
        };
      return { kind: 'box', base: mods.shift || mods.mod ? [...selection] : [] };
    case 'empty':
      return { kind: 'box', base: mods.shift || mods.mod ? [...selection] : [] };
  }
}

/** The pressed curves of a box (draw order): every visible one. */
export const boxCurves = (visible: readonly ShownCurve[]): CurveId[] =>
  visible.map((c) => ({ trackId: c.trackId, curve: c.curve }));

export type CurvesReadoutAt = { x: number; y: number; text: string };

/**
 * The drag readout at the dragged key (canvas px), from the document the drag shows now. Null
 * for a drag that is not a Curves drag or whose key is gone.
 */
export function curveDragReadout(
  asset: TimelineAsset,
  drag: Drag,
  scale: CurvesScale,
  tpf: number,
): CurvesReadoutAt | null {
  const spec = drag.gesture.spec;
  if (spec.kind === 'curve-key-move') {
    const ref = movedAnchor(drag, spec.anchor);
    const f = ref && resolveKeyRef(asset, ref);
    if (!ref || !f) return null;
    const k = f.clip.curves![f.curveIndex]!.keys[f.keyIndex]!;
    if (typeof k.value !== 'number') return null;
    // LS2b: the key's timeline position (`start + u / speed`; the label rounds it to a tick)
    const abs = f.clip.start + timelineTicksOf(f.clip, k.tick);
    return {
      x: (abs - scale.originTick) * scale.pxPerTick,
      y: valueToY(scale, k.value),
      text: `f${frameLabel(Math.round(abs) / tpf)}  ${k.value.toFixed(VALUE_DECIMALS)}`,
    };
  }
  if (spec.kind === 'curve-handle') {
    const f = resolveKeyRef(asset, spec.key);
    if (!f) return null;
    const k = f.clip.curves![f.curveIndex]!.keys[f.keyIndex]!;
    if (typeof k.value !== 'number') return null;
    const perSecond =
      k.tangentMode === 'break'
        ? spec.side === 'in'
          ? k.inTangent
          : k.outTangent
        : k.tangentMode === 'user'
          ? k.tangent
          : undefined;
    if (perSecond === undefined) return null;
    const abs = f.clip.start + timelineTicksOf(f.clip, k.tick);
    return {
      x: (abs - scale.originTick) * scale.pxPerTick,
      y: valueToY(scale, k.value),
      text: `${spec.side} ${perSecond.toFixed(VALUE_DECIMALS)}/s`,
    };
  }
  return null;
}

/**
 * The anchor of a key drag in the document it shows now: every moved key shifts by the same
 * frame delta, so it is the start anchor moved by the delta of its own curve's keys.
 */
function movedAnchor(drag: Drag, anchor: KeyRef): KeyRef | null {
  const same = (r: KeyRef) =>
    r.trackId === anchor.trackId && r.clipId === anchor.clipId && r.curve === anchor.curve;
  let before = Infinity;
  for (const r of drag.gesture.moving) if (same(r)) before = Math.min(before, r.tick);
  let after = Infinity;
  for (const r of drag.selection) if (same(r)) after = Math.min(after, r.tick);
  if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
  return { ...anchor, tick: anchor.tick + (after - before) };
}

/**
 * D6: why a track-list row is dimmed in Curves (it has nothing drawn there), or null. The reason
 * is the row's tooltip.
 */
export function curvesRowDim(
  asset: TimelineAsset,
  row: Row,
  memo?: Map<string, boolean>,
): string | null {
  if (row.kind === 'activation') return 'Activation tracks are not drawn in Curves';
  if (row.kind === 'event') return 'Event tracks are not drawn in Curves';
  const cache = memo ?? new Map<string, boolean>();
  for (const k of row.keys) {
    if (k.kind !== 'key') continue;
    const id = `${k.trackId}/${k.curve}`;
    let num = cache.get(id);
    if (num === undefined) {
      num = isNumberCurveId(asset, { trackId: k.trackId, curve: k.curve });
      cache.set(id, num);
    }
    if (num) return null;
  }
  return row.keys.some((k) => k.kind === 'key')
    ? 'No number curves: not drawn in Curves'
    : 'No keys: nothing to draw in Curves';
}
