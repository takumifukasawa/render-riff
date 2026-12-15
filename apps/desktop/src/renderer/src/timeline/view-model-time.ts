/**
 * Timeline panel view model, time axis (decision 0029 §7, §8 D5). Plain data + functions, no
 * React / DOM: the panel draws from these numbers. A `Viewport` is the right-hand lane area:
 * `originTick` is the tick at x = 0 (horizontal scroll), `pxPerTick` the zoom. Ticks stay
 * unrounded; editing snaps to display frames through `snapToDisplayFrame`.
 */
import type { FrameRate, TimelineEvaluation } from '@render-riff/timeline';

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
 * What an edit snaps to (decision 0037 §4.5, 0029 D5 "editing snaps to the snap target"). CA0:
 * display frames only; F2 slice C's tempo task adds a beats target (the nearest quarter beat) as
 * another `unit`, and a position snapped to a beat keeps its (off-frame) tick.
 */
export type SnapTarget = { readonly unit: 'frames'; readonly ticksPerFrame: number };

/** The display-frame snap target. */
export const frameSnap = (ticksPerFrame: number): SnapTarget => ({ unit: 'frames', ticksPerFrame });

/**
 * The one editing snap (0037 §4.5): key / clip / marker drags, `+ Clip`, K, the duration handle,
 * ease handles and menu positions all go through it, so a new snap target changes every edit at once.
 */
export function snapEditTick(tick: number, target: SnapTarget): number {
  return snapToDisplayFrame(tick, target.ticksPerFrame);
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
