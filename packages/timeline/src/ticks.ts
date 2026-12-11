/**
 * Time helpers (decision 0028 §1). Every time in a timeline file is an integer tick in int32;
 * the playhead `T` is a float64 tick count. `tickResolution` = ticks per second,
 * `ticksPerFrame = tickResolution × den / num` must be an integer. Conversions are unrounded.
 */
import type { FrameRate, TimelineEvaluation } from './types';

export const INT32_MIN = -(2 ** 31);
export const INT32_MAX = 2 ** 31 - 1;

/** An integer in int32: what every tick in a file must be. */
export function isTick(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= INT32_MIN && v <= INT32_MAX;
}

const isPositiveInt32 = (v: unknown): v is number => isTick(v) && v > 0;

/**
 * Ticks per display frame, or undefined when it is not a positive int32 integer (or the inputs
 * are not positive int32 integers): such a time model is invalid.
 */
export function ticksPerFrame(tickResolution: number, displayRate: FrameRate): number | undefined {
  if (!isPositiveInt32(tickResolution)) return undefined;
  if (!isPositiveInt32(displayRate.num) || !isPositiveInt32(displayRate.den)) return undefined;
  // exact while the product is a safe integer (both factors are < 2^31)
  const n = tickResolution * displayRate.den;
  if (!Number.isSafeInteger(n) || n % displayRate.num !== 0) return undefined;
  const tpf = n / displayRate.num;
  return isPositiveInt32(tpf) ? tpf : undefined;
}

export const ticksToSeconds = (ticks: number, tickResolution: number): number =>
  ticks / tickResolution;

export const secondsToTicks = (seconds: number, tickResolution: number): number =>
  seconds * tickResolution;

export const ticksToFrames = (ticks: number, ticksPerFrameValue: number): number =>
  ticks / ticksPerFrameValue;

export const framesToTicks = (frames: number, ticksPerFrameValue: number): number =>
  frames * ticksPerFrameValue;

/** The start of the display frame holding `ticks` (`frameLocked` evaluation). */
export const frameLockedTicks = (ticks: number, ticksPerFrameValue: number): number =>
  Math.floor(ticks / ticksPerFrameValue) * ticksPerFrameValue;

/** The tick a timeline evaluates at for playhead `ticks` (0028 §1 `T_eval`). */
export function evaluationTicks(
  ticks: number,
  evaluation: TimelineEvaluation,
  ticksPerFrameValue: number,
): number {
  return evaluation === 'frameLocked' ? frameLockedTicks(ticks, ticksPerFrameValue) : ticks;
}

/** The nearest display frame boundary (editing snaps to display frames). */
export const snapTicksToFrame = (ticks: number, ticksPerFrameValue: number): number =>
  Math.round(ticks / ticksPerFrameValue) * ticksPerFrameValue;
