/**
 * Timeline panel view model, time axis (decision 0029 §7, §8 D5). Plain data + functions, no
 * React / DOM: the panel draws from these numbers. A `Viewport` is the right-hand lane area:
 * `originTick` is the tick at x = 0 (horizontal scroll), `pxPerTick` the zoom. Ticks stay
 * unrounded; editing snaps to display frames through `snapToDisplayFrame`.
 */
import {
  beatTick,
  formatBarBeat,
  snapTickToBeat,
  ticksPerBeat,
  DEFAULT_BEATS_PER_BAR,
  type FrameRate,
  type TimelineEvaluation,
  type TimelineTempo,
} from '@render-riff/timeline';

export type Viewport = { readonly originTick: number; readonly pxPerTick: number };

export const MIN_PX_PER_FRAME = 0.01;
export const MAX_PX_PER_FRAME = 400;
/** Smallest distance between two ruler labels. */
export const MIN_MAJOR_PX = 60;
/** Smallest distance between two ruler ticks. */
export const MIN_MINOR_PX = 6;

export const tickToX = (v: Viewport, tick: number): number => (tick - v.originTick) * v.pxPerTick;
export const xToTick = (v: Viewport, x: number): number => x / v.pxPerTick + v.originTick;
export const pxPerFrame = (v: Viewport, ticksPerFrame: number): number =>
  v.pxPerTick * ticksPerFrame;

/** Round to the nearest display frame (ties away from zero upward as `Math.round`). */
export const snapToDisplayFrame = (tick: number, ticksPerFrame: number): number =>
  Math.round(tick / ticksPerFrame) * ticksPerFrame;

/**
 * What an edit snaps to (decision 0037 §4.4, 0029 D5 "editing snaps to the snap target"): display
 * frames, or with the Beats unit the nearest quarter of a beat. A position snapped to a beat keeps
 * its (off-frame) tick. `ticksPerFrame` is always set: the frame size stays the minimum clip length.
 */
export type SnapTarget =
  | { readonly unit: 'frames'; readonly ticksPerFrame: number }
  | {
      readonly unit: 'beats';
      readonly ticksPerFrame: number;
      readonly tempo: TimelineTempo;
      readonly tickResolution: number;
    };

/** The display-frame snap target. */
export const frameSnap = (ticksPerFrame: number): SnapTarget => ({ unit: 'frames', ticksPerFrame });

/** The quarter-beat snap target of `tempo`. */
export const beatSnap = (
  tempo: TimelineTempo,
  tickResolution: number,
  ticksPerFrame: number,
): SnapTarget => ({ unit: 'beats', ticksPerFrame, tempo, tickResolution });

/** Beats snap to this fraction of a beat (a 16th note in 4/4, U3). */
export const BEAT_SNAP_DIVISION = 4;

/**
 * The one editing snap (0037 §4.5): key / clip / marker drags, `+ Clip`, K, the duration handle,
 * ease handles and menu positions all go through it, so a new snap target changes every edit at once.
 */
export function snapEditTick(tick: number, target: SnapTarget): number {
  return target.unit === 'beats'
    ? snapTickToBeat(target.tempo, target.tickResolution, tick, BEAT_SNAP_DIVISION)
    : snapToDisplayFrame(tick, target.ticksPerFrame);
}

/**
 * The nearest snap position at or after (`dir` 1) / at or before (`dir` -1) `tick`: the bounds of a
 * drag, so a clamped position still sits on the snap grid.
 */
export function snapEditTickInward(tick: number, target: SnapTarget, dir: 1 | -1): number {
  if (target.unit === 'frames') {
    const f = (dir === 1 ? Math.ceil : Math.floor)(tick / target.ticksPerFrame);
    return f * target.ticksPerFrame;
  }
  const { tempo, tickResolution } = target;
  const per = ticksPerBeat(tempo, tickResolution) / BEAT_SNAP_DIVISION;
  const k0 = Math.round((tick - (tempo.offset ?? 0)) / per);
  for (let k = k0 + (dir === 1 ? -2 : 2); ; k += dir) {
    const t = beatTick(tempo, tickResolution, k / BEAT_SNAP_DIVISION);
    if (dir === 1 ? t >= tick : t <= tick) return t;
  }
}

/**
 * The display frame the picture shows at playhead `tick` (decision 0031 D1): `subFrame` the
 * nearest frame, `frameLocked` the frame holding the tick (floor). Shared by `K` and Record.
 * This is the picture's frame, not an editing snap: it stays on display frames under any
 * `SnapTarget` (a beats K snaps through `snapEditTick` in the caller, 0037 §4.4).
 */
export const shownFrameTick = (
  tick: number,
  ticksPerFrame: number,
  evaluation: TimelineEvaluation,
): number =>
  evaluation === 'frameLocked'
    ? Math.floor(tick / ticksPerFrame) * ticksPerFrame
    : snapToDisplayFrame(tick, ticksPerFrame);

/**
 * The start of the last display frame inside `[0, duration)`: `duration - tpf` on the frame grid
 * (D1), the last frame start before `duration` otherwise, and 0 for a timeline shorter than a frame.
 */
export const lastFrameTick = (duration: number, ticksPerFrame: number): number =>
  Math.max(0, Math.ceil(duration / ticksPerFrame) - 1) * ticksPerFrame;

/**
 * The tick K (a new key at the playhead) goes to: the shown frame (`keyFrameTick`) under the Frames
 * snap, the snapped quarter beat under Beats (0037 §4.4), clamped to the timeline.
 */
export function keyEditTick(
  asset: { readonly duration: number; readonly evaluation: TimelineEvaluation },
  tick: number,
  target: SnapTarget,
): number {
  if (target.unit === 'frames') return keyFrameTick(asset, tick, target.ticksPerFrame);
  const last = lastFrameTick(asset.duration, target.ticksPerFrame);
  return Math.min(Math.max(0, snapEditTick(tick, target)), last);
}

/** The tick a key (or a new track's key) at playhead `tick` goes to (D1): the shown frame, clamped. */
export function keyFrameTick(
  asset: { readonly duration: number; readonly evaluation: TimelineEvaluation },
  tick: number,
  ticksPerFrame: number,
): number {
  const t = shownFrameTick(tick, ticksPerFrame, asset.evaluation);
  return Math.min(Math.max(0, t), lastFrameTick(asset.duration, ticksPerFrame));
}

export function visibleTickRange(v: Viewport, widthPx: number): { start: number; end: number } {
  return { start: xToTick(v, 0), end: xToTick(v, widthPx) };
}

/** Integer frames touching the visible range: `first` = floor of the left edge, `last` = ceil of the right edge. */
export function visibleFrameRange(
  v: Viewport,
  widthPx: number,
  ticksPerFrame: number,
): { first: number; last: number } {
  const r = visibleTickRange(v, widthPx);
  return { first: Math.floor(r.start / ticksPerFrame), last: Math.ceil(r.end / ticksPerFrame) };
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Zoom by `factor` keeping the tick under `anchorX` where it is. Clamped to the zoom limits. */
export function zoomAround(
  v: Viewport,
  factor: number,
  anchorX: number,
  ticksPerFrame: number,
): Viewport {
  const ppf = clamp(pxPerFrame(v, ticksPerFrame) * factor, MIN_PX_PER_FRAME, MAX_PX_PER_FRAME);
  const pxPerTick = ppf / ticksPerFrame;
  const anchorTick = xToTick(v, anchorX);
  return { originTick: anchorTick - anchorX / pxPerTick, pxPerTick };
}

export const scrollByPx = (v: Viewport, dxPx: number): Viewport => ({
  originTick: v.originTick + dxPx / v.pxPerTick,
  pxPerTick: v.pxPerTick,
});

/**
 * RB2 (review L9), TP1: the viewport never shows a frame below 0 and keeps at least `marginPx` of
 * `[0, duration]` in view: the origin is clamped to `[0, duration - marginPx / pxPerTick]`, so
 * neither a sideways scroll nor a zoom out pushes the timeline off the lane area or reveals
 * negative time. A width of 0 (not laid out yet) only takes the lower bound.
 */
export function clampViewport(
  v: Viewport,
  duration: number,
  widthPx: number,
  marginPx = 20,
): Viewport {
  const hi = widthPx > 0 ? Math.max(0, duration - marginPx / v.pxPerTick) : Infinity;
  const originTick = clamp(v.originTick, 0, hi);
  return originTick === v.originTick ? v : { originTick, pxPerTick: v.pxPerTick };
}

/** Zoom step of the toolbar's zoom buttons. */
export const ZOOM_STEP = 1.5;

/**
 * Fit `[0, duration]` into `widthPx` with `marginPx` on the right (command `timeline.frameAll`);
 * the left edge is frame 0 itself, the viewport never shows time below it (TP1).
 */
export function frameAll(
  duration: number,
  widthPx: number,
  ticksPerFrame: number,
  marginPx = 20,
): Viewport {
  const usable = Math.max(1, widthPx - marginPx);
  const ppf = clamp(
    (usable / Math.max(1, duration)) * ticksPerFrame,
    MIN_PX_PER_FRAME,
    MAX_PX_PER_FRAME,
  );
  const pxPerTick = ppf / ticksPerFrame;
  return { originTick: 0, pxPerTick };
}

export type RulerTick = { tick: number; x: number; frame: number; major: boolean };

/** Frame steps tried for labels: 1-2-5 decades plus whole-second multiples of the display rate. */
function stepCandidates(fps: number): number[] {
  const set = new Set<number>();
  for (let e = 0; e <= 9; e++) for (const m of [1, 2, 5]) set.add(m * 10 ** e);
  for (const s of [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600])
    set.add(Math.max(1, Math.round(fps * s)));
  return [...set].sort((a, b) => a - b);
}

/**
 * Ruler ticks over `[0, widthPx]`. Labels (`major`) are on frames that are multiples of a step
 * chosen so neighbours are >= `MIN_MAJOR_PX` apart (every frame at high zoom, whole seconds when
 * zoomed out); minor ticks subdivide the step by 10 / 5 / 2 while they stay >= `MIN_MINOR_PX`.
 */
export function rulerTicks(
  v: Viewport,
  widthPx: number,
  ticksPerFrame: number,
  displayRate: FrameRate,
): RulerTick[] {
  const ppf = pxPerFrame(v, ticksPerFrame);
  const fps = displayRate.num / displayRate.den;
  const step = stepCandidates(fps).find((s) => s * ppf >= MIN_MAJOR_PX) ?? 1e10;
  let div = 1;
  for (const d of [10, 5, 2]) {
    if (step % d === 0 && (step / d) * ppf >= MIN_MINOR_PX) {
      div = d;
      break;
    }
  }
  const sub = step / div;
  const { first, last } = visibleFrameRange(v, widthPx, ticksPerFrame);
  const out: RulerTick[] = [];
  for (let f = Math.ceil(first / sub) * sub; f <= last; f += sub) {
    const tick = f * ticksPerFrame;
    const x = tickToX(v, tick);
    if (x < 0 || x > widthPx) continue;
    out.push({ tick, x, frame: f, major: f % step === 0 });
  }
  return out;
}

// ---- tempo ruler and lane grid (0037 §4.3) ---------------------------------------------------------

export type BeatRulerTick = {
  tick: number;
  x: number;
  /** A labelled tick (taller). */
  major: boolean;
  /** `17` for a bar, `17.3` for a beat; null on an unlabelled tick. */
  label: string | null;
  bar: number;
  beat: number;
};

/** Beat lines are drawn from this spacing on; bar lines from `MIN_BAR_LINE_PX` (thinned by doubling). */
export const MIN_BEAT_LINE_PX = 10;
export const MIN_BAR_LINE_PX = 10;

type BeatSpan = { first: number; last: number; per: number; bpb: number };

/** Beat indices `[first, last]` touching the visible range, with their spacing. */
function beatSpan(v: Viewport, widthPx: number, tempo: TimelineTempo, res: number): BeatSpan {
  const per = ticksPerBeat(tempo, res);
  const r = visibleTickRange(v, widthPx);
  const off = tempo.offset ?? 0;
  return {
    first: Math.floor((r.start - off) / per) - 1,
    last: Math.ceil((r.end - off) / per) + 1,
    per,
    bpb: tempo.beatsPerBar ?? DEFAULT_BEATS_PER_BAR,
  };
}

/** Smallest power of two `s` with `s * px >= min`. */
function doubling(px: number, min: number): number {
  let s = 1;
  while (s * px < min && s < 2 ** 30) s *= 2;
  return s;
}

const barIndex = (n: number, bpb: number): number => Math.floor(n / bpb);

/**
 * Ruler ticks of the Beats unit over `[0, widthPx]`: a tick on every beat once beats are >=
 * `MIN_MINOR_PX` apart (else on bars, thinned by doubling), labelled `bar` on bar lines and `bar.beat`
 * on beats when labels fit `MIN_MAJOR_PX`. The grid continues before `offset` (bars 0, -1, ...).
 */
export function beatRulerTicks(
  v: Viewport,
  widthPx: number,
  tempo: TimelineTempo,
  res: number,
): BeatRulerTick[] {
  const { first, last, per, bpb } = beatSpan(v, widthPx, tempo, res);
  const pxBeat = per * v.pxPerTick;
  const pxBar = pxBeat * bpb;
  const beatLabels = pxBeat >= MIN_MAJOR_PX;
  const barStep = doubling(pxBar, MIN_MAJOR_PX);
  const tickStep = pxBeat >= MIN_MINOR_PX ? 1 : doubling(pxBar, MIN_MINOR_PX) * bpb;
  const out: BeatRulerTick[] = [];
  for (let n = Math.ceil(first / tickStep) * tickStep; n <= last; n += tickStep) {
    const tick = beatTick(tempo, res, n);
    const x = tickToX(v, tick);
    if (x < 0 || x > widthPx) continue;
    const bi = barIndex(n, bpb);
    const bar = bi + 1;
    const beat = n - bi * bpb + 1;
    const onBar = beat === 1;
    const labelBar = onBar && (bar - 1) % barStep === 0 && pxBar >= MIN_MAJOR_PX / barStep;
    const label = beatLabels ? (onBar ? `${bar}` : `${bar}.${beat}`) : labelBar ? `${bar}` : null;
    out.push({ tick, x, major: label !== null, label, bar, beat });
  }
  return out;
}

/** The lane grid's lines (absolute ticks): beats only when `MIN_BEAT_LINE_PX` apart, bars thinned by doubling. */
export function laneGridLines(
  v: Viewport,
  widthPx: number,
  tempo: TimelineTempo,
  res: number,
): { beats: number[]; bars: number[] } {
  const { first, last, per, bpb } = beatSpan(v, widthPx, tempo, res);
  const pxBeat = per * v.pxPerTick;
  const barStep = doubling(pxBeat * bpb, MIN_BAR_LINE_PX);
  const range = visibleTickRange(v, widthPx);
  const beats: number[] = [];
  const bars: number[] = [];
  for (let n = first; n <= last; n++) {
    const tick = beatTick(tempo, res, n);
    if (tick < range.start || tick > range.end) continue;
    const onBar = n - barIndex(n, bpb) * bpb === 0;
    if (onBar) {
      if (barIndex(n, bpb) % barStep === 0) bars.push(tick);
    } else if (pxBeat >= MIN_BEAT_LINE_PX) beats.push(tick);
  }
  return { beats, bars };
}

/** `bar.beat` of `tick` for tooltips (re-exported so panel code needs one import). */
export const barBeatText = (tempo: TimelineTempo, res: number, tick: number): string =>
  formatBarBeat(tempo, res, tick);
