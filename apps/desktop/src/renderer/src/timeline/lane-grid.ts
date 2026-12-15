/**
 * The tempo grid on the lanes (decision 0037 §4.3): faint beat lines and bar lines, thinned by zoom
 * (`laneGridLines`), drawn over the row bands and clips and under the end shade. `drawLanes` calls
 * `drawLaneGrid` once per redraw; without a grid (no tempo) it draws nothing. The lines are
 * 1 px full-height rects, so a redraw costs one fillRect per visible line.
 */
import type { TimelineTokens } from '../kit';
import { tickToX, type Viewport } from './view-model';

/** The grid lines to draw (absolute ticks, visible range only, already thinned by zoom). */
export type LaneGrid = {
  /** Beat lines (faint). */
  readonly beats: readonly number[];
  /** Bar lines. */
  readonly bars: readonly number[];
};

/** Draws `grid` over the lane area (`w` x `h` px); nothing when `grid` is absent. */
export function drawLaneGrid(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: TimelineTokens,
  v: Viewport,
  grid: LaneGrid | undefined,
): void {
  if (!grid) return;
  const lines = (ticks: readonly number[], color: string | undefined) => {
    if (!color) return;
    ctx.fillStyle = color;
    for (const tick of ticks) {
      const x = Math.round(tickToX(v, tick));
      if (x >= 0 && x < w) ctx.fillRect(x, 0, t.lineW, h);
    }
  };
  lines(grid.beats, t.gridBeat);
  lines(grid.bars, t.gridBar);
}
