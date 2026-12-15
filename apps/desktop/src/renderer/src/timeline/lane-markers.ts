/**
 * Event markers on the lanes (decision 0037 §5.5; CA0 seam, F2 slice C). `drawLanes` hands every
 * marker of an event row here, so the marker look (a flag with its name, dimmed after `duration`)
 * changes in this file only. CA0 draws a marker as before: the key glyph in the marker colour.
 */
import type { TimelineTokens } from '../kit';
import { traceKeyGlyph } from './key-glyph';
import type { RowKey } from './view-model';

/** One marker at `x` on the row centre `yc`; `fill` is the marker colour or the selection colour. */
export function drawMarker(
  ctx: CanvasRenderingContext2D,
  t: TimelineTokens,
  k: RowKey,
  x: number,
  yc: number,
  fill: string,
): void {
  traceKeyGlyph(ctx, k.glyphLeft, k.glyphRight, x, yc, t.keyR);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = t.keyEdge;
  ctx.lineWidth = t.lineW;
  ctx.stroke();
}
