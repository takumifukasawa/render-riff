/**
 * Curve evaluation (decision 0028 §3). A curve is bound once (`bindCurve`): key positions, values,
 * modes, resolved tangents and easing functions go into preallocated typed arrays, so
 * `evalCurve` / `curveKeyIndex` allocate nothing per call.
 *
 * Segment i: `x_i <= t < x_{i+1}` (a key's own position belongs to the segment on its right),
 * found by a last-segment cache (that segment or the next) and else a binary search. Its mode is
 * the LEFT key's `interpolation`. `h = (x_{i+1} − x_i) / unitsPerSecond`; tangents are slopes per
 * second (curve keys: value per second, `unitsPerSecond = tickResolution`) or dy/dx (custom
 * easings: `unitsPerSecond = 1`). One key -> its value; before the first key -> first value; at or
 * after the last key -> last value.
 *
 * Tangents (cubic): `user` = `tangent` in and out; `break` = `inTangent` / `outTangent`, missing
 * = 0; `auto` (default) computed here: end keys 0; inner keys from the neighbour slopes `dL`, `dR`:
 * `dL·dR <= 0` -> 0, else `(hR·dL + hL·dR) / (hL + hR)` limited to `3·min(|dL|, |dR|)`
 * (Fritsch–Carlson). Every key gets in / out tangents whatever its mode, so a cubic segment whose
 * other key is not cubic uses that key's auto value when `auto`, else its stored numbers (or 0).
 */
import { linearEasing, resolveEasing, type BoundEasings, type EasingFn } from './easing';
import type { EasingRef, Interpolation, KeyTangents, TimelineKey } from './types';

export const INTERP_CONSTANT = 0;
export const INTERP_LINEAR = 1;
export const INTERP_CUBIC = 2;
export const INTERP_EASE = 3;

const INTERP_CODE: Record<Interpolation, number> = {
  constant: INTERP_CONSTANT,
  linear: INTERP_LINEAR,
  cubic: INTERP_CUBIC,
  ease: INTERP_EASE,
};

/** A bound curve. Treat as read-only except through the functions of this module. */
export type BoundCurve = {
  readonly count: number;
  /** Key positions (ticks relative to the clip start, or easing x). */
  readonly xs: Float64Array;
  /** Key values; NaN for non-number values (use `curveKeyIndex` for those). */
  readonly values: Float64Array;
  /** Interpolation codes (`INTERP_*`) of the segment starting at each key. */
  readonly modes: Uint8Array;
  /** Resolved slopes per second. */
  readonly inTangents: Float64Array;
  readonly outTangents: Float64Array;
  /** Easing of each `ease` segment (linear elsewhere). */
  readonly eases: readonly EasingFn[];
  readonly unitsPerSecond: number;
  /** Last segment found (the cache). */
  segment: number;
};

/** What `bindKeys` needs of one key besides its position and value. */
export type BindableKey = KeyTangents & { interpolation: Interpolation; ease?: EasingRef };

/**
 * Bind a key sequence: `xs` strictly increasing, `values` numbers (NaN for non-numbers).
 * Shared by curves and custom easings.
 */
export function bindKeys(
  keys: readonly BindableKey[],
  xs: ArrayLike<number>,
  values: ArrayLike<number>,
  unitsPerSecond: number,
  easings?: BoundEasings,
): BoundCurve {
  const n = keys.length;
  const c: BoundCurve = {
    count: n,
    xs: Float64Array.from(xs),
    values: Float64Array.from(values),
    modes: new Uint8Array(n),
    inTangents: new Float64Array(n),
    outTangents: new Float64Array(n),
    eases: keys.map((k) =>
      k.interpolation === 'ease' ? resolveEasing(k.ease, easings) : linearEasing,
    ),
    unitsPerSecond,
    segment: 0,
  };
  for (let i = 0; i < n; i++) {
    const k = keys[i]!;
    c.modes[i] = INTERP_CODE[k.interpolation] ?? INTERP_CONSTANT;
    const mode = k.tangentMode ?? 'auto';
    let tIn: number;
    let tOut: number;
    if (mode === 'user') {
      tIn = tOut = k.tangent ?? 0;
    } else if (mode === 'break') {
      tIn = k.inTangent ?? 0;
      tOut = k.outTangent ?? 0;
    } else {
      tIn = tOut = autoTangent(c, i);
    }
    c.inTangents[i] = Number.isFinite(tIn) ? tIn : 0;
    c.outTangents[i] = Number.isFinite(tOut) ? tOut : 0;
  }
  return c;
}

/** The `auto` tangent of key i (0028 §3), slope per second. */
function autoTangent(c: BoundCurve, i: number): number {
  if (i === 0 || i >= c.count - 1) return 0;
  const { xs, values, unitsPerSecond } = c;
  const hL = (xs[i]! - xs[i - 1]!) / unitsPerSecond;
  const hR = (xs[i + 1]! - xs[i]!) / unitsPerSecond;
  const dL = (values[i]! - values[i - 1]!) / hL;
  const dR = (values[i + 1]! - values[i]!) / hR;
  if (!(dL * dR > 0)) return 0; // extremum, flat side, or NaN (non-number values)
  const m = (hR * dL + hL * dR) / (hL + hR);
  const limit = 3 * Math.min(Math.abs(dL), Math.abs(dR));
  return Math.abs(m) > limit ? Math.sign(m) * limit : m;
}

/** Number value of a key, NaN for strings / booleans / bindings. */
const numberOf = (k: TimelineKey): number => (typeof k.value === 'number' ? k.value : NaN);

/**
 * Bind the keys of one curve (ticks relative to the clip start, tangents in value per second).
 * `easings` resolves `custom:<name>` eases (`bindEasings`).
 */
export function bindCurve(
  keys: readonly TimelineKey[],
  tickResolution: number,
  easings?: BoundEasings,
): BoundCurve {
  return bindKeys(
    keys,
    keys.map((k) => k.tick),
    keys.map(numberOf),
    tickResolution,
    easings,
  );
}

/**
 * Index i of the segment `x_i <= t < x_{i+1}` for `x_0 <= t < x_{n−1}` (callers handle the ends).
 * Tries the cached segment and the next one first, else a binary search; updates the cache.
 */
export function findSegment(c: BoundCurve, t: number): number {
  const xs = c.xs;
  const last = c.count - 1;
  let i = c.segment;
  if (i >= 0 && i < last && xs[i]! <= t) {
    if (t < xs[i + 1]!) return i;
    if (i + 1 < last && t < xs[i + 2]!) return (c.segment = i + 1);
  }
  let lo = 0;
  let hi = last; // invariant: xs[lo] <= t < xs[hi]
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (xs[mid]! <= t) lo = mid;
    else hi = mid;
  }
  i = lo;
  return (c.segment = i);
}

/**
 * The key whose value holds at `t` under constant interpolation: the left key of the segment,
 * the first key before it, the last key at or after it; -1 for no keys. Use it for non-number
 * values (constant keys only).
 */
export function curveKeyIndex(c: BoundCurve, t: number): number {
  const n = c.count;
  if (n === 0) return -1;
  if (n === 1 || t < c.xs[0]!) return 0;
  if (t >= c.xs[n - 1]!) return n - 1;
  return findSegment(c, t);
}

/**
 * The value of a number curve at `t` written to `out[index]` (NaN for no keys). The per-frame
 * form: V8 boxes a double returned from a call it does not inline (16 B each), a typed-array
 * store does not, so evaluators that must not allocate per frame use this one.
 */
export function evalCurveInto(c: BoundCurve, t: number, out: Float64Array, index: number): void {
  const n = c.count;
  const xs = c.xs;
  const vs = c.values;
  if (n === 0) {
    out[index] = NaN;
    return;
  }
  if (n === 1 || t < xs[0]!) {
    out[index] = vs[0]!;
    return;
  }
  if (t >= xs[n - 1]!) {
    out[index] = vs[n - 1]!;
    return;
  }
  const i = findSegment(c, t);
  const x0 = xs[i]!;
  const hx = xs[i + 1]! - x0;
  const s = (t - x0) / hx;
  const v0 = vs[i]!;
  const v1 = vs[i + 1]!;
  switch (c.modes[i]) {
    case INTERP_LINEAR:
      out[index] = v0 + (v1 - v0) * s;
      return;
    case INTERP_CUBIC: {
      const h = hx / c.unitsPerSecond;
      const s2 = s * s;
      const s3 = s2 * s;
      out[index] =
        (2 * s3 - 3 * s2 + 1) * v0 +
        (s3 - 2 * s2 + s) * h * c.outTangents[i]! +
        (-2 * s3 + 3 * s2) * v1 +
        (s3 - s2) * h * c.inTangents[i + 1]!;
      return;
    }
    case INTERP_EASE:
      out[index] = v0 + (v1 - v0) * c.eases[i]!(s);
      return;
    default:
      out[index] = v0;
  }
}

const evalScratch = new Float64Array(1);

/** The value of a number curve at `t` (NaN for no keys). See `evalCurveInto`. */
export function evalCurve(c: BoundCurve, t: number): number {
  evalCurveInto(c, t, evalScratch, 0);
  return evalScratch[0]!;
}
