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
 */
import { resolveEasing, type BoundEasings, type EasingFn } from './easing';
import type { ClipBase, ClipEase, Extrapolation } from './types';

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
