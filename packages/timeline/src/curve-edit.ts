/**
 * Pure helpers of the Curves view (decision 0033 §2, renderer-neutral): resolved tangents, the
 * slope of a bound curve, tangent-mode switches that keep the drawn shape, and the polyline a
 * painter strokes. Nothing here knows pixels or the DOM; the painter passes `ticksPerPixel`.
 */
import {
  bindCurve,
  findSegment,
  INTERP_CUBIC,
  INTERP_EASE,
  INTERP_LINEAR,
  type BoundCurve,
} from './curve';
import type { DocOp, DocPath } from '@render-riff/doc-ops';
import type { BoundEasings } from './easing';
import type { TangentMode, TimelineAsset, TimelineKey } from './types';

// ---- Curves view types (shared by the model, painter and commands) -----------------------------

/** A key of a property / param clip curve, by position in the file (`keyIndex` = list index). */
export type CurveKeyRef = {
  trackId: string;
  clipId: string;
  curveIndex: number;
  keyIndex: number;
};

/** The tangent actions of the key menu / `timeline.setTangentMode`: three stored modes + Flat. */
export type TangentAction = TangentMode | 'flat';

/** Which side of a key a tangent handle sits on. */
export type HandleSide = 'in' | 'out';

/** The visible window of the Curves canvas: absolute ticks and value units. */
export type CurvesViewRange = {
  tickFrom: number;
  tickTo: number;
  valueFrom: number;
  valueTo: number;
};

/** Why a tangent side of a key has no effect (RC5). */
export type TangentSideReason = 'first-key' | 'last-key' | 'not-cubic' | 'not-number';
/**
 * Which tangent sides of key `index` shape the curve (RC5; header of `curve.ts`): a segment uses
 * its LEFT key's interpolation, so the Out slope matters only when this key is `cubic` and has a
 * next key, the In slope only when the previous key is `cubic`. Non-number keys have none.
 */
export type EffectiveTangentSides = {
  in: boolean;
  out: boolean;
  reasonIn?: TangentSideReason;
  reasonOut?: TangentSideReason;
};
export function effectiveTangentSides(
  keys: readonly TimelineKey[],
  index: number,
): EffectiveTangentSides {
  const k = keys[index];
  if (!k || typeof k.value !== 'number') {
    return { in: false, out: false, reasonIn: 'not-number', reasonOut: 'not-number' };
  }
  const r: EffectiveTangentSides = { in: true, out: true };
  if (index === 0) {
    r.in = false;
    r.reasonIn = 'first-key';
  } else if (keys[index - 1]!.interpolation !== 'cubic') {
    r.in = false;
    r.reasonIn = 'not-cubic';
  }
  if (index >= keys.length - 1) {
    r.out = false;
    r.reasonOut = 'last-key';
  } else if (k.interpolation !== 'cubic') {
    r.out = false;
    r.reasonOut = 'not-cubic';
  }
  return r;
}

// ---- tangents ----------------------------------------------------------------------------------

/** The bound in / out slopes (value per second) of every key: what the evaluator uses. */
export function resolvedTangents(
  keys: readonly TimelineKey[],
  tickResolution: number,
  easings?: BoundEasings,
): { in: number[]; out: number[] } {
  const c = bindCurve(keys, tickResolution, easings);
  return { in: Array.from(c.inTangents), out: Array.from(c.outTangents) };
}

/** d(ease)/ds by central difference, one-sided at 0 and 1. */
function easeDerivative(f: (s: number) => number, s: number): number {
  const e = 1e-6;
  const a = Math.max(0, s - e);
  const b = Math.min(1, s + e);
  return (f(b) - f(a)) / (b - a);
}

/**
 * The slope (value per second) of a bound number curve at tick `t`: linear = chord, cubic = the
 * Hermite derivative, ease = chord x ease'(s), constant = 0. Outside the key range 0. A key's own
 * tick belongs to the segment on its right (as `evalCurve`).
 */
export function curveSlopeAt(c: BoundCurve, t: number): number {
  const n = c.count;
  if (n < 2 || !(t >= c.xs[0]!) || t >= c.xs[n - 1]!) return 0;
  const i = findSegment(c, t);
  const x0 = c.xs[i]!;
  const hx = c.xs[i + 1]! - x0;
  const s = (t - x0) / hx;
  const h = hx / c.unitsPerSecond;
  const v0 = c.values[i]!;
  const v1 = c.values[i + 1]!;
  switch (c.modes[i]) {
    case INTERP_LINEAR:
      return (v1 - v0) / h;
    case INTERP_CUBIC: {
      const s2 = s * s;
      const dv =
        (6 * s2 - 6 * s) * v0 +
        (3 * s2 - 4 * s + 1) * h * c.outTangents[i]! +
        (6 * s - 6 * s2) * v1 +
        (3 * s2 - 2 * s) * h * c.inTangents[i + 1]!;
      return dv / h;
    }
    case INTERP_EASE:
      return ((v1 - v0) * easeDerivative(c.eases[i]!, s)) / h;
    default:
      return 0;
  }
}

// ---- tangent mode switches ---------------------------------------------------------------------

export type TangentModeResult = {
  ops: DocOp[];
  /** Refs skipped: non-number keys and refs that do not resolve. */
  skipped: number;
};

const isNum = (k: TimelineKey): boolean => typeof k.value === 'number';

type CurveKeys = { path: DocPath; keys: readonly TimelineKey[] };

function findCurve(asset: TimelineAsset, r: CurveKeyRef): CurveKeys | null {
  const track = asset.tracks.find((t) => t.id === r.trackId);
  if (!track || (track.kind !== 'property' && track.kind !== 'param')) return null;
  const clip = track.clips.find((c) => c.id === r.clipId);
  const curve = clip?.curves[r.curveIndex];
  if (!curve) return null;
  return {
    path: ['tracks', r.trackId, 'clips', r.clipId, 'curves', r.curveIndex, 'keys'],
    keys: curve.keys,
  };
}

/** The tangent a `user` key takes from a `break` key: the cubic side, the mean when both. */
function breakToUser(keys: readonly TimelineKey[], i: number): number {
  const k = keys[i]!;
  const tin = k.inTangent ?? 0;
  const tout = k.outTangent ?? 0;
  const hasIn = i > 0;
  const hasOut = i < keys.length - 1;
  const inCubic = hasIn && keys[i - 1]!.interpolation === 'cubic';
  const outCubic = hasOut && k.interpolation === 'cubic';
  if (inCubic && outCubic) return (tin + tout) / 2;
  if (inCubic) return tin;
  if (outCubic) return tout;
  // No cubic side: the numbers are unused, keep the mean of the sides that exist.
  if (hasIn && hasOut) return (tin + tout) / 2;
  return hasIn ? tin : tout;
}

/**
 * Doc ops that switch the tangent mode of the given keys (0033 §2). `auto -> user` stores the
 * resolved slope (end keys 0), `user -> break` copies it to both sides, `break -> user` keeps the
 * cubic side (mean when both), any -> `auto` removes the numbers; `flat` is `user` with slope 0
 * (a `break` key gets both sides 0). Non-number keys and refs that do not resolve are skipped and
 * counted; keys already in the target state produce no ops. Resolved slopes come from the input
 * asset, which is exact because an `auto` key reads values only.
 */
export function tangentModeOps(
  asset: TimelineAsset,
  refs: readonly CurveKeyRef[],
  action: TangentAction,
): TangentModeResult {
  const ops: DocOp[] = [];
  let skipped = 0;
  const resolved = new Map<string, { in: number[]; out: number[] }>();
  for (const r of refs) {
    const found = findCurve(asset, r);
    const key = found?.keys[r.keyIndex];
    if (!found || !key || !isNum(key)) {
      skipped++;
      continue;
    }
    const base: DocPath = [...found.path, r.keyIndex];
    const mode = key.tangentMode ?? 'auto';
    const set = (field: string, value: unknown) =>
      ops.push({ op: 'set', path: [...base, field], value });
    const remove = (field: string) => {
      if (field in key) ops.push({ op: 'remove', path: [...base, field] });
    };

    if (action === 'auto') {
      for (const f of [
        'tangent',
        'inTangent',
        'outTangent',
        ...(mode === 'auto' ? [] : ['tangentMode']),
      ])
        remove(f);
    } else if (action === 'flat') {
      if (mode === 'break') {
        if (key.inTangent !== 0) set('inTangent', 0);
        if (key.outTangent !== 0) set('outTangent', 0);
      } else {
        if (mode !== 'user') set('tangentMode', 'user');
        if (key.tangent !== 0) set('tangent', 0);
      }
    } else if (action === 'user') {
      if (mode === 'user') continue;
      let value: number;
      if (mode === 'break') {
        value = breakToUser(found.keys, r.keyIndex);
        remove('inTangent');
        remove('outTangent');
      } else {
        value = autoSlope(asset, found, r, resolved);
      }
      set('tangentMode', 'user');
      set('tangent', value);
    } else {
      if (mode === 'break') continue;
      const value = mode === 'user' ? (key.tangent ?? 0) : autoSlope(asset, found, r, resolved);
      remove('tangent');
      set('tangentMode', 'break');
      set('inTangent', value);
      set('outTangent', value);
    }
  }
  return { ops, skipped };
}

/** Resolved slope of an auto key (memoised per curve for a multi-key selection). */
function autoSlope(
  asset: TimelineAsset,
  found: CurveKeys,
  r: CurveKeyRef,
  memo: Map<string, { in: number[]; out: number[] }>,
): number {
  const id = `${r.trackId}\0${r.clipId}\0${r.curveIndex}`;
  let t = memo.get(id);
  if (!t) memo.set(id, (t = resolvedTangents(found.keys, asset.tickResolution)));
  return t.out[r.keyIndex]!;
}

// ---- polyline ----------------------------------------------------------------------------------

export type CurvePathOptions = {
  /** Visible tick range (curve ticks, i.e. relative to the clip start). */
  fromTick: number;
  toTick: number;
  /** Ticks per CSS pixel. */
  ticksPerPixel: number;
  /** Largest gap between samples of a curved segment, in pixels (default 2). */
  maxStepPx?: number;
};

/** Polyline vertices: `ticks[i]`, `values[i]`, in tick order (equal ticks = a vertical jump). */
export type CurvePathPoints = { ticks: number[]; values: number[] };

/**
 * The polyline of a bound number curve over the visible range (0033 D5): per segment through the
 * key points (constant = step, linear = chord, cubic / ease sampled every `maxStepPx`), covering
 * the keys inside the range plus one key to each side so the line leaves the view. Where more than
 * a few vertices share one pixel column only the first, minimum, maximum and last are kept, so the
 * count is bounded by the width, not the key count. Keys outside the range cost nothing.
 */
export function curvePath(c: BoundCurve, opts: CurvePathOptions): CurvePathPoints {
  const out: CurvePathPoints = { ticks: [], values: [] };
  const n = c.count;
  if (n === 0) return out;
  const { fromTick, toTick, ticksPerPixel: tpp } = opts;
  const step = tpp * (opts.maxStepPx ?? 2);
  const xs = c.xs;
  const vs = c.values;

  // Key window: last key at or before fromTick .. first key at or after toTick.
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (xs[mid]! <= fromTick) lo = mid;
    else hi = mid;
  }
  const first = xs[hi]! <= fromTick ? hi : lo;
  const a = first;
  let b = n - 1;
  lo = first;
  while (b - lo > 1) {
    const mid = (lo + b) >>> 1;
    if (xs[mid]! >= toTick) b = mid;
    else lo = mid;
  }
  const last = xs[lo]! >= toTick ? lo : b;

  // Column accumulator.
  let col = NaN;
  let pending: number[] = []; // vertex indices (into `all`) of the current column
  const allT: number[] = [];
  const allV: number[] = [];
  const flush = () => {
    if (pending.length === 0) return;
    let pick = pending;
    if (pending.length > 4) {
      let mn = pending[0]!;
      let mx = pending[0]!;
      for (const p of pending) {
        if (allV[p]! < allV[mn]!) mn = p;
        if (allV[p]! > allV[mx]!) mx = p;
      }
      pick = [...new Set([pending[0]!, mn, mx, pending[pending.length - 1]!])].sort(
        (p, q) => p - q,
      );
    }
    for (const p of pick) {
      out.ticks.push(allT[p]!);
      out.values.push(allV[p]!);
    }
    pending = [];
  };
  const push = (t: number, v: number) => {
    const cc = Math.floor(t / tpp);
    if (cc !== col) {
      flush();
      col = cc;
    }
    allT.push(t);
    allV.push(v);
    pending.push(allT.length - 1);
  };

  push(xs[a]!, vs[a]!);
  for (let i = a; i < last; i++) {
    const x0 = xs[i]!;
    const x1 = xs[i + 1]!;
    const mode = c.modes[i];
    if (mode === INTERP_CUBIC || mode === INTERP_EASE) {
      // Sample only the part near the view; the end points stay exact.
      const s0 = Math.max(x0, fromTick - step);
      const s1 = Math.min(x1, toTick + step);
      if (s0 > x0) push(s0, evalAt(c, s0));
      const count = Math.max(1, Math.ceil((s1 - s0) / step));
      for (let j = 1; j < count; j++) {
        const t = s0 + ((s1 - s0) * j) / count;
        push(t, evalAt(c, t));
      }
      if (s1 < x1) push(s1, evalAt(c, s1));
    } else if (mode !== INTERP_LINEAR) {
      push(x1, vs[i]!); // constant: hold to the next key, then jump
    }
    push(x1, vs[i + 1]!);
  }
  flush();
  return out;
}

/** The value inside the segment starting at the key at or before `t`. */
function evalAt(c: BoundCurve, t: number): number {
  const i = findSegment(c, t);
  const x0 = c.xs[i]!;
  const hx = c.xs[i + 1]! - x0;
  const s = (t - x0) / hx;
  const v0 = c.values[i]!;
  const v1 = c.values[i + 1]!;
  if (c.modes[i] === INTERP_CUBIC) {
    const h = hx / c.unitsPerSecond;
    const s2 = s * s;
    const s3 = s2 * s;
    return (
      (2 * s3 - 3 * s2 + 1) * v0 +
      (s3 - 2 * s2 + s) * h * c.outTangents[i]! +
      (-2 * s3 + 3 * s2) * v1 +
      (s3 - s2) * h * c.inTangents[i + 1]!
    );
  }
  return v0 + (v1 - v0) * c.eases[i]!(s);
}
