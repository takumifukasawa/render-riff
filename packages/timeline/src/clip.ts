/**
 * Clips in time (decision 0028 §3): which clip a track samples at `T` (extrapolation `hold` /
 * `none`) and the clip ease in / out weight. Nothing here allocates per call.
 *
 * Outside clips: the clip containing `T` (half-open `[start, start + duration)`); else the last
 * clip ending at or before `T` if its post is `hold` (sampled at `r = duration`); else the first
 * clip starting after `T` if its pre is `hold` (sampled at `r = 0`); else nothing. Post of the
 * previous clip wins over pre of the next.
 *
 * Weight at clip-relative `r` (`a` = easeIn ticks, `b` = easeOut ticks, `d` = duration):
 * `wIn = r < a ? E_in(r/a) : 1`, `wOut = r > d − b ? E_out((d − r)/b) : 1`, `w = min(wIn, wOut)`.
 * Bind the ease once (`bindClipEase`), then call `clipEaseWeight` per frame. Numbers blend
 * `base + (clipValue − base)·w` (`blendClipValue`); non-numbers take the clip value while `w > 0`.
 *
 * Speed / loop (LS1): curves read the clip-local tick `u = localTickAt(clip, r)` = `r·speed`, wrapped
 * into `[0, loop.ticks)` with a loop; the ease weight stays on `r` (timeline time). At the clip end
 * (post `hold`, `r = duration`) an exact cycle end gives `u = loop.ticks` (the end value, not a jump
 * back to the cycle start), decided in integers: `duration·speedMilli mod (loop.ticks·1000) = 0`.
 */
import { resolveEasing, type BoundEasings, type EasingFn } from './easing';
import type { ClipBase, ClipEase, ClipLoop, Extrapolation } from './types';

/** Where a track samples: clip `index` at clip-relative tick `r`. */
export type ClipSample = { index: number; r: number };

export function createClipSample(): ClipSample {
  return { index: -1, r: 0 };
}

/**
 * Pick the clip of `clips` (start order, no overlaps) sampled at absolute tick `t` and write it to
 * `out`. `defaultExtrapolation` stands for an absent field (`hold`; activation and param tracks pass `none`,
 * 0028 §7). Returns false (and `out.index = -1`) when nothing is written at `t`.
 */
export function sampleClips(
  clips: readonly ClipBase[],
  t: number,
  out: ClipSample,
  defaultExtrapolation: Extrapolation = 'hold',
): boolean {
  // last clip with start <= t
  let lo = 0;
  let hi = clips.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (clips[mid]!.start <= t) lo = mid + 1;
    else hi = mid;
  }
  const prev = lo - 1;
  if (prev >= 0) {
    const c = clips[prev]!;
    if (t < c.start + c.duration) {
      out.index = prev;
      out.r = t - c.start;
      return true;
    }
    if ((c.postExtrapolation ?? defaultExtrapolation) === 'hold') {
      out.index = prev;
      out.r = c.duration;
      return true;
    }
  }
  const next = clips[lo];
  if (next && (next.preExtrapolation ?? defaultExtrapolation) === 'hold') {
    out.index = lo;
    out.r = 0;
    return true;
  }
  out.index = -1;
  out.r = 0;
  return false;
}

/** The clip fields the ease weight reads. */
export type EasedClip = { duration: number; easeIn?: ClipEase; easeOut?: ClipEase };

/** A clip's ease in / out with the easings resolved (`bindClipEase`, once per clip). */
export type BoundClipEase = {
  readonly duration: number;
  /** easeIn ticks (0 = none). */
  readonly inTicks: number;
  /** easeOut ticks (0 = none). */
  readonly outTicks: number;
  readonly easeIn: EasingFn;
  readonly easeOut: EasingFn;
};

/** Resolve a clip's ease in / out (absent ease = `linear`). Call at bind time. */
export function bindClipEase(clip: EasedClip, easings?: BoundEasings): BoundClipEase {
  return {
    duration: clip.duration,
    inTicks: clip.easeIn?.ticks ?? 0,
    outTicks: clip.easeOut?.ticks ?? 0,
    easeIn: resolveEasing(clip.easeIn?.ease, easings),
    easeOut: resolveEasing(clip.easeOut?.ease, easings),
  };
}

/**
 * Ease weight at clip-relative tick `r`: in 0..1 for named easings (custom easings may
 * overshoot), 1 when the clip has no ease. No allocation.
 */
export function clipEaseWeight(e: BoundClipEase, r: number): number {
  const a = e.inTicks;
  const b = e.outTicks;
  const d = e.duration;
  const wIn = a > 0 && r < a ? e.easeIn(r / a) : 1;
  const wOut = b > 0 && r > d - b ? e.easeOut((d - r) / b) : 1;
  return Math.min(wIn, wOut);
}

/** `base + (clipValue − base)·w` (number values under a clip weight). */
export const blendClipValue = (base: number, clipValue: number, w: number): number =>
  base + (clipValue - base) * w;

// ---- speed / loop (LS1) ---------------------------------------------------------------------------

/** The clip fields the clip-local time map reads. */
export type RetimedClip = { duration: number; speed?: number; loop?: ClipLoop };

/** `speed·1000` as an integer (speed is stored with at most 3 decimals); 1000 when absent. */
export const speedMilliOf = (clip: { speed?: number }): number =>
  clip.speed === undefined ? 1000 : Math.round(clip.speed * 1000);

/**
 * `u` from clip-relative `r`: `U = r·speedMilli` is an exact integer for an integer `r`, so the
 * wrap (`U mod L·1000`) and the end-of-cycle test are exact (speed 0.1 has no float drift).
 */
function localTick(speedMilli: number, loopTicks: number, duration: number, r: number): number {
  const U = r * speedMilli;
  if (loopTicks <= 0) return U / 1000;
  const LM = loopTicks * 1000;
  let m = U % LM;
  if (m === 0 && r === duration && U > 0) return loopTicks; // end of the last cycle: end value
  if (m < 0) m += LM;
  return m / 1000;
}

const isRetimed = (clip: RetimedClip): boolean =>
  clip.loop !== undefined || speedMilliOf(clip) !== 1000;

/**
 * Clip-local tick (where curves and keys live) at clip-relative timeline tick `r`. A clip without
 * speed / loop returns `r` unchanged (old files evaluate as before). No allocation.
 */
export function localTickAt(clip: RetimedClip, r: number): number {
  if (!isRetimed(clip)) return r;
  return localTick(speedMilliOf(clip), clip.loop?.ticks ?? 0, clip.duration, r);
}

/** `localTickAt` rounded half up: the tick a write (K, Record, key drag, paste) stores. */
export function localWriteTickAt(clip: RetimedClip, r: number): number {
  return Math.floor(localTickAt(clip, r) + 0.5);
}

/**
 * The inverse: clip-relative timeline tick of clip-local tick `u` in loop cycle `cycle` (0 = the
 * first): `(u + cycle·loop.ticks) / speed`. May be fractional (drawing only; snap rounds).
 */
export function timelineTicksOf(clip: RetimedClip, u: number, cycle = 0): number {
  if (!isRetimed(clip)) return u;
  const local = u + cycle * (clip.loop?.ticks ?? 0);
  return (local * 1000) / speedMilliOf(clip);
}

/** A clip's speed / loop resolved once at bind time (`localTickBound` per frame). */
export type BoundClipTime = {
  /** False for a clip without speed / loop: `u = r`. */
  readonly retimed: boolean;
  readonly speedMilli: number;
  /** 0 = no loop. */
  readonly loopTicks: number;
  readonly duration: number;
};

export function bindClipTime(clip: RetimedClip): BoundClipTime {
  return {
    retimed: isRetimed(clip),
    speedMilli: speedMilliOf(clip),
    loopTicks: clip.loop?.ticks ?? 0,
    duration: clip.duration,
  };
}

/** `localTickAt` on a bound clip. No allocation. */
export function localTickBound(t: BoundClipTime, r: number): number {
  return t.retimed ? localTick(t.speedMilli, t.loopTicks, t.duration, r) : r;
}
