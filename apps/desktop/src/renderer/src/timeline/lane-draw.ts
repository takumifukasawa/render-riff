/**
 * Timeline panel painters (TB7a): the ruler and the clip lanes on a 2D canvas, from the view model.
 * Only what is on screen is drawn: rows in the scroll window, clips overlapping the visible tick
 * range, keys of that range (two binary searches per row, memoised). Colours and sizes come in
 * through `TimelineTokens` (read from the tokens by the kit canvas), never literals.
 */
import type { TimelineTokens } from '../kit';
import {
  createVisibleMemo,
  rulerTicks,
  tickToX,
  visibleTickRange,
  type FlatRow,
  type Viewport,
} from './view-model';
import { visibleRowWindow } from './panel-model';
import type { FrameRate } from '@render-riff/timeline';

export type VisibleMemo = ReturnType<typeof createVisibleMemo>;

export type LaneScene = {
  rows: readonly FlatRow[];
  viewport: Viewport;
  scrollTop: number;
  /** Timeline length in ticks (the end line). */
  duration: number;
  memo: VisibleMemo;
};

function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
}

/** The clip lanes: alternating row bands, clip bars with ease ramps, keys and event markers. */
export function drawLanes(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: TimelineTokens,
  s: LaneScene,
): number {
  ctx.fillStyle = t.laneBg;
  ctx.fillRect(0, 0, w, h);
  const { first, last } = visibleRowWindow(s.scrollTop, h, t.rowH, s.rows.length, 1);
  const range = visibleTickRange(s.viewport, w);
  const margin = (t.keyR + t.lineW) / s.viewport.pxPerTick;
  let drawnKeys = 0;
  for (let i = first; i < last; i++) {
    const fr = s.rows[i]!;
    const y0 = i * t.rowH - s.scrollTop;
    if (i % 2 === 1) {
      ctx.fillStyle = t.laneAlt;
      ctx.fillRect(0, y0, w, t.rowH);
    }
    ctx.fillStyle = t.laneLine;
    ctx.fillRect(0, y0 + t.rowH - t.lineW, w, t.lineW);
    if (!fr.summary) continue;
    const yc = y0 + t.rowH / 2;
    for (const c of s.memo.clips(fr.row, range.start, range.end)) {
      const x0 = tickToX(s.viewport, c.start);
      const x1 = tickToX(s.viewport, c.start + c.duration);
      const top = y0 + t.clipInset;
      const bh = t.rowH - 2 * t.clipInset;
      ctx.fillStyle = t.clipFill;
      ctx.fillRect(x0, top, x1 - x0, bh);
      ctx.strokeStyle = t.clipEdge;
      ctx.lineWidth = t.lineW;
      ctx.strokeRect(x0, top, x1 - x0, bh);
      if (c.easeIn > 0 || c.easeOut > 0) {
        ctx.strokeStyle = t.ease;
        ctx.beginPath();
        if (c.easeIn > 0) {
          ctx.moveTo(x0, top + bh);
          ctx.lineTo(tickToX(s.viewport, c.start + c.easeIn), top);
        }
        if (c.easeOut > 0) {
          ctx.moveTo(tickToX(s.viewport, c.start + c.duration - c.easeOut), top);
          ctx.lineTo(x1, top + bh);
        }
        ctx.stroke();
      }
    }
    for (const k of s.memo.keys(fr.row, range.start - margin, range.end + margin)) {
      const x = tickToX(s.viewport, k.tick);
      diamond(ctx, x, yc, t.keyR);
      ctx.fillStyle = k.kind === 'marker' ? t.marker : t.key;
      ctx.fill();
      ctx.strokeStyle = t.keyEdge;
      ctx.lineWidth = t.lineW;
      ctx.stroke();
      drawnKeys++;
    }
  }
  const xe = tickToX(s.viewport, s.duration);
  if (xe >= 0 && xe <= w) {
    ctx.fillStyle = t.end;
    ctx.fillRect(xe, 0, t.lineW, h);
  }
  return drawnKeys;
}

/** The ruler ticks (frames); the labels are DOM (tooltips), see `TimelinePanel`. */
export function drawRuler(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: TimelineTokens,
  v: Viewport,
  ticksPerFrame: number,
  displayRate: FrameRate,
): void {
  ctx.fillStyle = t.rulerBg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = t.rulerTick;
  ctx.fillRect(0, h - t.lineW, w, t.lineW);
  for (const k of rulerTicks(v, w, ticksPerFrame, displayRate)) {
    const len = k.major ? t.tickMajor : t.tickMinor;
    ctx.fillRect(Math.round(k.x), h - t.lineW - len, t.lineW, len);
  }
}
