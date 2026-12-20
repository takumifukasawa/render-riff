/**
 * Time helpers (decision 0028 §1). Every time in a timeline file is an integer tick in int32;
 * the playhead `T` is a float64 tick count. `tickResolution` = ticks per second,
 * `ticksPerFrame = tickResolution × den / num` must be an integer. Conversions are unrounded.
 */
import {
  DEFAULT_BEATS_PER_BAR,
  type FrameRate,
  type TimelineEvaluation,
  type TimelineTempo,
} from './types';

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

// ---- tempo grid (0037 §4.2) ---------------------------------------------------------------------

/** Ticks per beat (unrounded): `60 / bpm × tickResolution`. */
export const ticksPerBeat = (tempo: TimelineTempo, tickResolution: number): number =>
  (60 / tempo.bpm) * tickResolution;

/**
 * The tick of beat `n` (0 = bar 1 beat 1, any integer; negative = before `offset`):
 * `round(offset + n × 60 / bpm × tickResolution)` (0028 §1 rounding). A fractional `n` gives the
 * rounded tick of that fraction of the grid (quarter beats: `n = k / 4`).
 */
export const beatTick = (tempo: TimelineTempo, tickResolution: number, n: number): number =>
  Math.round((tempo.offset ?? 0) + n * ticksPerBeat(tempo, tickResolution));

/** The tick of `bar.beat` (both 1-based; bars before `offset` are 0, -1, ...). */
export const barBeatTick = (
  tempo: TimelineTempo,
  tickResolution: number,
  bar: number,
  beat: number,
): number =>
  beatTick(
    tempo,
    tickResolution,
    (bar - 1) * (tempo.beatsPerBar ?? DEFAULT_BEATS_PER_BAR) + beat - 1,
  );

/**
 * Where `tick` lies on the grid: `beatIndex` = the beat `n` with `beatTick(n) <= tick <
 * beatTick(n + 1)` (rounded beat ticks, so a beat's own tick is that beat), `bar` / `beat`
 * 1-based (DAW numbering: bar 0, -1, ... before `offset`), `fraction` 0..1 inside the beat.
 */
export type BarBeat = { bar: number; beat: number; beatIndex: number; fraction: number };

export function barBeatAt(tempo: TimelineTempo, tickResolution: number, tick: number): BarBeat {
  const per = ticksPerBeat(tempo, tickResolution);
  let n = Math.floor((tick - (tempo.offset ?? 0)) / per);
  // the beat ticks are rounded: step to the beat whose rounded range holds `tick`
  while (beatTick(tempo, tickResolution, n) > tick) n--;
  while (beatTick(tempo, tickResolution, n + 1) <= tick) n++;
  const a = beatTick(tempo, tickResolution, n);
  const b = beatTick(tempo, tickResolution, n + 1);
  const bpb = tempo.beatsPerBar ?? DEFAULT_BEATS_PER_BAR;
  const barIndex = Math.floor(n / bpb);
  return {
    bar: barIndex + 1,
    beat: n - barIndex * bpb + 1,
    beatIndex: n,
    fraction: (tick - a) / (b - a),
  };
}

/** `bar.beat` text (`17.3`) of the beat holding `tick`. */
export function formatBarBeat(tempo: TimelineTempo, tickResolution: number, tick: number): string {
  const p = barBeatAt(tempo, tickResolution, tick);
  return `${p.bar}.${p.beat}`;
}

/**
 * The nearest `1 / division` of a beat (default 4: a quarter beat, 0037 §4.4), as a rounded tick.
 * A tick it returned snaps to itself.
 */
export function snapTickToBeat(
  tempo: TimelineTempo,
  tickResolution: number,
  tick: number,
  division = 4,
): number {
  const per = ticksPerBeat(tempo, tickResolution) / division;
  const k = Math.round((tick - (tempo.offset ?? 0)) / per);
  return beatTick(tempo, tickResolution, k / division);
}
