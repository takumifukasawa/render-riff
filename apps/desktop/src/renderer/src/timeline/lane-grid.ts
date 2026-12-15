/**
 * The tempo grid on the lanes (decision 0037 §4.3; CA0 seam, F2 slice C): faint beat lines and bar
 * lines, thinned by zoom, drawn over the row bands and clips and under the end shade. `drawLanes`
 * calls `drawLaneGrid` once per redraw; without a grid (no tempo, or the Frames unit) it draws
 * nothing. CA0 defines the seam only: no grid is ever passed yet.
 */
import type { TimelineTokens } from '../kit';
import type { Viewport } from './view-model';

/** The grid lines to draw (absolute ticks, visible range only, already thinned by zoom). */
export type LaneGrid = {
  /** Beat lines (faint). */
  readonly beats: readonly number[];
  /** Bar lines. */
  readonly bars: readonly number[];
};

/** Draws `grid` over the lane area (`w` x `h` px); nothing when `grid` is absent. */
export function drawLaneGrid(
  _ctx: CanvasRenderingContext2D,
  _w: number,
  _h: number,
  _t: TimelineTokens,
  _v: Viewport,
  grid: LaneGrid | undefined,
): void {
  if (!grid) return;
  // F2 slice C (tempo task): beat and bar lines from the tempo tokens
}
