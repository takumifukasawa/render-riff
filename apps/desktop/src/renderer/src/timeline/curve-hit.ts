/**
 * Timeline panel Curves view, what lies under the pointer (decision 0033 D4 / D7): tangent handle
 * geometry and the hit test with its priority and click cycling. Plain data + functions.
 *
 * Priority (D7): handles of selected keys > keys of selected curves (a curve holding a selected
 * key) or keys already selected > other keys, the curve drawn last first > the curve line drawn
 * last. A second click at the same point cycles through the coincident keys (`cycle`).
 */
import {
  effectiveTangentSides,
  evalCurve,
  speedMilliOf,
  type HandleSide,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import {
  curveIdOfKey,
  curveInstances,
  cycleTicksOfInstance,
  instanceCurve,
  isFirstCycleKey,
  keyTickOf,
  localTickOfInstance,
  unwrappedLocalTickOf,
  valueToY,
  type CurveInstance,
  type CurvesScale,
  type ShownCurve,
} from './curve-view';
import { keyRefId, resolveKeyRef, type ClipRef, type KeyRef } from './gesture-refs';
import { tickToX, xToTick } from './view-model-time';

// ---- handles (D4) ------------------------------------------------------------------------------

/** Handle length along the slope, in pixels. */
export const HANDLE_PX = 48;
/** A neighbour key nearer than this (pixels along x) halves the distance instead. */
export const HANDLE_NEAR_PX = 96;
/** The steepest handle on screen (degrees); keeps slopes finite. */
export const HANDLE_MAX_DEG = 89;
export const HANDLE_MAX_SCREEN_SLOPE = Math.tan((HANDLE_MAX_DEG * Math.PI) / 180);

export type HandleGeom = {
  readonly key: KeyRef;
  readonly side: HandleSide;
  /** Key point and handle end (canvas pixels). */
  readonly keyX: number;
  readonly keyY: number;
  readonly x: number;
  readonly y: number;
  /** The slope the handle shows (value per clip-local second, as stored). */
  readonly slope: number;
};

/**
 * Screen slope (dy / dx, y downward) of a value-per-second slope. LS2b: tangents are stored per
 * clip-local second; a clip with `speed` runs `speed` clip-local seconds per timeline second, so
 * the drawn slope is `stored · speed` (pass the clip's speed; 1 for plain clips).
 */
export function screenSlope(
  s: CurvesScale,
  slope: number,
  tickResolution: number,
  speed = 1,
): number {
  return ((-slope * speed) / tickResolution) * (s.pxPerValue / s.pxPerTick);
}

/** Value-per-second slope (per clip-local second: `/ speed`) of a screen slope (dy / dx, y downward). */
export function valueSlope(
  s: CurvesScale,
  screen: number,
  tickResolution: number,
  speed = 1,
): number {
  return (-screen * (s.pxPerTick / s.pxPerValue) * tickResolution) / speed;
}

/** Sides of key `i` whose segment is cubic (in: the segment from key i - 1). */
export function cubicSides(keys: readonly TimelineKey[], i: number): HandleSide[] {
  const e = effectiveTangentSides(keys, i);
  const out: HandleSide[] = [];
  if (e.in) out.push('in');
  if (e.out) out.push('out');
  return out;
}

/**
 * The handles of one key (D4): sides whose segment is cubic, `HANDLE_PX` along the resolved slope,
 * half the x distance to the neighbour key when that is nearer than `HANDLE_NEAR_PX`.
 */
export function keyHandles(asset: TimelineAsset, s: CurvesScale, key: KeyRef): HandleGeom[] {
  const found = resolveKeyRef(asset, key);
  if (!found) return [];
  const inst: CurveInstance = {
    clip: { trackId: key.trackId, clipId: key.clipId },
    clipStart: found.clip.start,
    clipDuration: found.clip.duration,
    curveIndex: found.curveIndex,
    curve: found.clip.curves![found.curveIndex]!,
    keys: found.clip.curves![found.curveIndex]!.keys,
    time: found.clip,
  };
  const i = found.keyIndex;
  const keys = inst.keys;
  const bound = instanceCurve(asset, inst);
  const k = keys[i]!;
  const speed = speedMilliOf(found.clip) / 1000;
  const keyX = tickToX(s, keyTickOf(inst, k.tick));
  const keyY = valueToY(s, k.value as number);
  const out: HandleGeom[] = [];
  for (const side of cubicSides(keys, i)) {
    const dir = side === 'out' ? 1 : -1;
    const slope = side === 'out' ? bound.outTangents[i]! : bound.inTangents[i]!;
    const neighbour = keys[i + dir]!;
    const nearPx = Math.abs(tickToX(s, keyTickOf(inst, neighbour.tick)) - keyX);
    const len = nearPx < HANDLE_NEAR_PX ? nearPx / 2 : HANDLE_PX;
    const m = screenSlope(s, slope, asset.tickResolution, speed);
    const ux = 1 / Math.hypot(1, m);
    out.push({
      key,
      side,
      keyX,
      keyY,
      x: keyX + dir * len * ux,
      y: keyY + dir * len * m * ux,
      slope,
    });
  }
  return out;
}

// ---- hit test (D7) -----------------------------------------------------------------------------

export type CurvesHitTolerances = { keyPx: number; handlePx: number; curvePx: number };
export const DEFAULT_CURVES_HIT_TOLERANCES: CurvesHitTolerances = {
  keyPx: 6,
  handlePx: 6,
  curvePx: 4,
};
/** Two clicks this close (pixels) are "at the same point" for cycling. */
export const CYCLE_SAME_POINT_PX = 3;

/** The last key a click picked, to cycle on the next click at the same point. */
export type CurvesHitCycle = { readonly x: number; readonly y: number; readonly keyId: string };

export type CurvesHit =
  | { kind: 'handle'; key: KeyRef; side: HandleSide }
  /** `candidates`: every key under the pointer in priority order (the picked one included). */
  | { kind: 'key'; key: KeyRef; candidates: KeyRef[]; cycle: CurvesHitCycle }
  /** On the curve line of a shown curve: `tick` is the pointer's (absolute, unsnapped). */
  | { kind: 'curve'; curve: ShownCurve; clip: ClipRef; tick: number; value: number }
  | { kind: 'empty' };

export type CurvesHitInput = {
  asset: TimelineAsset;
  /** The visible curves in draw order (the last is on top). */
  curves: readonly ShownCurve[];
  selection: readonly KeyRef[];
  scale: CurvesScale;
  /** Pointer, canvas pixels. */
  x: number;
  y: number;
  tolerances?: CurvesHitTolerances;
  /** The previous click's pick (cycling). */
  cycle?: CurvesHitCycle | null;
};

/** First index with `keys[i].tick >= t`. */
function lowerBound(keys: readonly TimelineKey[], t: number): number {
  let a = 0;
  let b = keys.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (keys[m]!.tick < t) a = m + 1;
    else b = m;
  }
  return a;
}

export function hitCurves(input: CurvesHitInput): CurvesHit {
  const { asset, curves, selection, scale: s, x, y } = input;
  const tol = input.tolerances ?? DEFAULT_CURVES_HIT_TOLERANCES;
  const shownIds = new Set(curves.map((c) => c.id));

  // 1. Handles of selected keys on visible curves (nearest wins).
  let best: { d: number; hit: CurvesHit } | null = null;
  for (const r of selection) {
    if (!shownIds.has(curveIdOfKey(r))) continue;
    for (const h of keyHandles(asset, s, r)) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d <= tol.handlePx && (!best || d < best.d))
        best = { d, hit: { kind: 'handle', key: r, side: h.side } };
    }
  }
  if (best) return best.hit;

  // 2. / 3. Keys under the pointer.
  const selectedIds = new Set(selection.map(keyRefId));
  const selectedCurves = new Set(selection.map(curveIdOfKey));
  const dt = tol.keyPx / s.pxPerTick;
  const pointerTick = xToTick(s, x);
  type Cand = { ref: KeyRef; tier: number; d: number; order: number };
  const cands: Cand[] = [];
  curves.forEach((c, order) => {
    for (const inst of curveInstances(asset, c)) {
      const keys = inst.keys;
      // LS2b: keys at their timeline positions; first-cycle keys only (ghosts are never hit)
      const i0 = lowerBound(keys, unwrappedLocalTickOf(inst, pointerTick - dt));
      for (let i = i0; i < keys.length; i++) {
        const k = keys[i]!;
        const kx = tickToX(s, keyTickOf(inst, k.tick));
        if (kx > x + tol.keyPx) break;
        if (typeof k.value !== 'number' || !isFirstCycleKey(inst, k.tick)) continue;
        const d = Math.hypot(kx - x, valueToY(s, k.value) - y);
        if (d > tol.keyPx) continue;
        const ref: KeyRef = { ...inst.clip, curve: c.curve, tick: k.tick };
        const tier = selectedIds.has(keyRefId(ref)) || selectedCurves.has(c.id) ? 0 : 1;
        cands.push({ ref, tier, d, order });
      }
    }
  });
  if (cands.length > 0) {
    cands.sort((p, q) => p.tier - q.tier || p.d - q.d || q.order - p.order);
    const candidates = cands.map((c) => c.ref);
    let pick = 0;
    const cy = input.cycle;
    if (cy && Math.hypot(cy.x - x, cy.y - y) <= CYCLE_SAME_POINT_PX) {
      const at = candidates.findIndex((r) => keyRefId(r) === cy.keyId);
      if (at >= 0) pick = (at + 1) % candidates.length;
    }
    const key = candidates[pick]!;
    return { kind: 'key', key, candidates, cycle: { x, y, keyId: keyRefId(key) } };
  }

  // 4. The curve line drawn last.
  for (let ci = curves.length - 1; ci >= 0; ci--) {
    const c = curves[ci]!;
    for (const inst of curveInstances(asset, c)) {
      const rel = pointerTick - inst.clipStart;
      if (rel < 0 || rel > inst.clipDuration || inst.keys.length === 0) continue;
      // LS2b: the curve of later loop cycles is a ghost (not hit)
      const cycle = cycleTicksOfInstance(inst);
      if (cycle > 0 && rel > cycle) continue;
      // (unwrapped: the first cycle's end is u = loop.ticks, not the next cycle's 0)
      const value = evalCurve(instanceCurve(asset, inst), unwrappedLocalTickOf(inst, pointerTick));
      if (Math.abs(valueToY(s, value) - y) <= tol.curvePx)
        return { kind: 'curve', curve: c, clip: inst.clip, tick: pointerTick, value };
    }
  }
  return { kind: 'empty' };
}

/**
 * RC7: the interpolation of the segment under a `curve` hit, for the hover tooltip: the one of the
 * key the segment leaves (a segment uses its left key's). Null before the first key, on or after
 * the last key (held flat), and for any other hit.
 */
export function segmentLabelOf(asset: TimelineAsset, hit: CurvesHit): string | null {
  if (hit.kind !== 'curve') return null;
  const inst = curveInstances(asset, hit.curve).find(
    (i) => i.clip.clipId === hit.clip.clipId && i.clip.trackId === hit.clip.trackId,
  );
  if (!inst) return null;
  const rel = unwrappedLocalTickOf(inst, hit.tick); // LS2b: curve hits are in the first cycle
  const keys = inst.keys;
  let i = lowerBound(keys, rel); // first key with tick >= rel
  if (i >= keys.length || keys[i]!.tick > rel) i--; // -> the last key with tick <= rel
  if (i < 0 || i >= keys.length - 1) return null;
  const k = keys[i]!;
  switch (k.interpolation) {
    case 'cubic':
      return 'Cubic';
    case 'linear':
      return 'Linear';
    case 'constant':
      return 'Constant';
    case 'ease':
      return `Ease: ${k.ease ?? 'linear'}`;
    default:
      return null;
  }
}

/**
 * UX5: the shown curve whose value at the pointer's tick is nearest to the pointer's value (in
 * pixels), for "Add key here" on empty space with several curves shown. Only curves with a clip
 * and keys at that tick count; null when none does.
 */
export function nearestCurveAt(
  asset: TimelineAsset,
  curves: readonly ShownCurve[],
  s: CurvesScale,
  x: number,
  y: number,
): ShownCurve | null {
  const pointerTick = xToTick(s, x);
  let best: { d: number; curve: ShownCurve } | null = null;
  for (const c of curves) {
    for (const inst of curveInstances(asset, c)) {
      const rel = pointerTick - inst.clipStart;
      if (rel < 0 || rel > inst.clipDuration || inst.keys.length === 0) continue;
      const u = localTickOfInstance(inst, pointerTick);
      const d = Math.abs(valueToY(s, evalCurve(instanceCurve(asset, inst), u)) - y);
      if (!best || d < best.d) best = { d, curve: c };
    }
  }
  return best?.curve ?? null;
}
