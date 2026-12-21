/**
 * Evaluating a bound timeline (decision 0028 §3-§5, §7): `evalBoundTimeline(bound, T, out)`
 * writes the timeline layer of one frame into a `TimelineOutput` made once by
 * `createTimelineOutput(bound)`. Nothing is allocated per call.
 *
 * `T` is the playhead in (float) ticks; `frameLocked` timelines evaluate at the start of its
 * display frame (`evaluationTicks`, inlined). Per track: the sampled clip (`sampleClips`, extrapolation
 * `hold` / `none`), its ease weight `w` (`clipEaseWeight`) and each curve at the clip-relative
 * tick. Tracks run in asset order, so a later track overwrites a channel an earlier one wrote.
 *
 * The output, per field slot (`bound.fields[i]`, same index in `out.fields`):
 * - `written[ch]` 1 when a track wrote channel `ch` this frame (0 = the layer below shows:
 *   outside clips with `none`, a clip without a curve for it, an unresolved binding);
 * - `values[ch]` the non-number value (string / boolean / entity id of a `{binding}`) or null for
 *   a number channel, whose value is `numbers[ch]`;
 * - `weights[ch]` the clip ease weight: numbers compose as `base + (numbers[ch] − base)·w` with
 *   `base` = the value under the timeline layer (0028 §3; `blendClipValue`). Non-numbers are only
 *   written while `w > 0` (weight 1).
 * - `changed` true when any of those differs from the previous call (the first call after
 *   `createTimelineOutput` counts every written field as changed). `out.changedFields[0 ..
 *   changedFieldCount)` lists the changed slots, so a frame with nothing changed touches nothing.
 * Per activation slot (`bound.activations[i]`): `enabled` = inside a clip of its track (or where
 * the clip's extrapolation holds), written every frame (0028 §7), `changed` as above.
 *
 * Plain data + functions.
 */
import type { BoundTimeline } from './bind';
import { clipEaseWeight, sampleClips } from './clip';
import { curveKeyIndex, evalCurveInto } from './curve';

/** One field's values this frame (see the module header). */
export type TimelineFieldOutput = {
  readonly numbers: Float64Array;
  readonly weights: Float64Array;
  readonly written: Uint8Array;
  readonly values: (string | boolean | null)[];
  changed: boolean;
  /** Previous call's values (compared for `changed`). */
  readonly prevNumbers: Float64Array;
  readonly prevWeights: Float64Array;
  readonly prevWritten: Uint8Array;
  readonly prevValues: (string | boolean | null)[];
};

export type TimelineActivationOutput = {
  enabled: boolean;
  changed: boolean;
  /** -1 before the first call, else 0 / 1. */
  prev: number;
};

export type TimelineOutput = {
  /** Same order as `bound.fields`. */
  readonly fields: readonly TimelineFieldOutput[];
  /** Same order as `bound.activations`. */
  readonly activations: readonly TimelineActivationOutput[];
  /** Indices of the changed fields: `[0, changedFieldCount)`. */
  readonly changedFields: Int32Array;
  changedFieldCount: number;
  /** Indices of the changed activations: `[0, changedActivationCount)`. */
  readonly changedActivations: Int32Array;
  changedActivationCount: number;
  /** The tick the last call evaluated at (after `frameLocked`). */
  tick: number;
};

/** The preallocated output for `bound` (make one per bind). */
export function createTimelineOutput(bound: BoundTimeline): TimelineOutput {
  const fields = bound.fields.map((f) => ({
    numbers: new Float64Array(f.size),
    weights: new Float64Array(f.size),
    written: new Uint8Array(f.size),
    values: new Array<string | boolean | null>(f.size).fill(null),
    changed: false,
    prevNumbers: new Float64Array(f.size),
    prevWeights: new Float64Array(f.size),
    prevWritten: new Uint8Array(f.size),
    prevValues: new Array<string | boolean | null>(f.size).fill(null),
  }));
  return {
    fields,
    activations: bound.activations.map(() => ({ enabled: false, changed: false, prev: -1 })),
    changedFields: new Int32Array(fields.length),
    changedFieldCount: 0,
    changedActivations: new Int32Array(bound.activations.length),
    changedActivationCount: 0,
    tick: 0,
  };
}

/**
 * Evaluate `bound` at playhead `T` (ticks) into `out` (`createTimelineOutput(bound)`). Returns
 * the number of changed fields + activations.
 */
export function evalBoundTimeline(bound: BoundTimeline, T: number, out: TimelineOutput): number {
  // `evaluationTicks` inlined: a double returned from a call V8 does not inline is boxed (16 B)
  const tpf = bound.ticksPerFrame;
  const t = bound.evaluation === 'frameLocked' ? Math.floor(T / tpf) * tpf : T;
  out.tick = t;
  const fields = out.fields;
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]!;
    f.prevNumbers.set(f.numbers);
    f.prevWeights.set(f.weights);
    f.prevWritten.set(f.written);
    const v = f.values;
    const pv = f.prevValues;
    for (let c = 0; c < v.length; c++) pv[c] = v[c]!;
    f.written.fill(0);
  }
  const acts = out.activations;
  const tracks = bound.tracks;
  for (let k = 0; k < tracks.length; k++) {
    const track = tracks[k]!;
    const sample = track.sample;
    if (track.kind === 'activation') {
      // activation clips default to extrapolation none (0028 §7)
      acts[track.activation]!.enabled = sampleClips(track.clips, t, sample, 'none');
      continue;
    }
    // param clips default to extrapolation none too (0028 §7); property clips to hold
    const inClip = sampleClips(track.clips, t, sample, track.kind === 'param' ? 'none' : 'hold');
    if (!inClip) continue;
    const clip = track.boundClips[sample.index]!;
    const r = sample.r;
    const ease = clip.ease;
    const w = ease.inTicks === 0 && ease.outTicks === 0 ? 1 : clipEaseWeight(ease, r);
    // curves read the clip-local tick (speed / loop, LS1); the ease above stays on `r`.
    // `localTickBound` inlined (a double returned from a call is boxed, see `evaluationTicks`);
    // the eval tests below the speed / loop describe cover it.
    const tm = clip.time;
    let u = r;
    if (tm.retimed) {
      const U = r * tm.speedMilli;
      const L = tm.loopTicks;
      if (L <= 0) u = U / 1000;
      else {
        const LM = L * 1000;
        const m = U % LM;
        u = m === 0 && r === tm.duration && U > 0 ? L : m / 1000;
      }
    }
    const curves = clip.curves;
    for (let j = 0; j < curves.length; j++) {
      const cv = curves[j]!;
      const f = fields[cv.slot]!;
      const ch = cv.channel;
      if (cv.values === null) {
        evalCurveInto(cv.curve, u, f.numbers, ch);
        f.values[ch] = null;
        f.weights[ch] = w;
        f.written[ch] = 1;
      } else if (w > 0) {
        f.values[ch] = cv.values[curveKeyIndex(cv.curve, u)]!;
        f.numbers[ch] = 0;
        f.weights[ch] = 1;
        f.written[ch] = 1;
      }
    }
  }
  let nf = 0;
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]!;
    let changed = false;
    const n = f.written.length;
    for (let c = 0; c < n; c++) {
      const wr = f.written[c]!;
      if (wr !== f.prevWritten[c]) {
        changed = true;
        break;
      }
      if (
        wr === 1 &&
        (f.numbers[c] !== f.prevNumbers[c] ||
          f.weights[c] !== f.prevWeights[c] ||
          f.values[c] !== f.prevValues[c])
      ) {
        changed = true;
        break;
      }
    }
    f.changed = changed;
    if (changed) out.changedFields[nf++] = i;
  }
  out.changedFieldCount = nf;
  let na = 0;
  for (let i = 0; i < acts.length; i++) {
    const a = acts[i]!;
    const now = a.enabled ? 1 : 0;
    a.changed = now !== a.prev;
    a.prev = now;
    if (a.changed) out.changedActivations[na++] = i;
  }
  out.changedActivationCount = na;
  return nf + na;
}
