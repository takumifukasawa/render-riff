/**
 * Event markers on the lanes (decision 0037 §5.5, CA7). `drawLanes` hands an event row's markers
 * here (`drawMarkerRow`); a collapsed binding row draws its markers' glyph only (`drawMarker`).
 *
 * Look: a flag (a pole the row's height minus the clip inset, a pennant right of it at the top);
 * the event name right of the pennant, clipped at the next marker (no reflow, no overlap); the
 * selection colour when picked (the invalid colour during a blocked drag); the warning colour for a
 * name no component on the bound entity handles (D5); dimmed after `duration` ("never fires").
 * Same-tick markers are drawn in list order, so the last one is on top and its name shows.
 * Colours and sizes come from `TimelineTokens`.
 */
import type { TimelineTokens } from '../kit';
import { tickToX, type RowKey, type Viewport } from './view-model';

/** Opacity of a marker after the timeline's end (it never fires, 0037 §5.5). */
export const AFTER_END_ALPHA = 0.4;

/** What the marker painter needs besides the row (absent: no names known, nothing warns). */
export type LaneMarkerInfo = {
  /** The names the bound entity's components handle for an event track; null = not known. */
  known(trackId: string): ReadonlySet<string> | null;
};

/** The pennant's size (px) from the key size token. */
const pennant = (t: TimelineTokens) => ({ w: 2 * t.keyR, h: 1.5 * t.keyR });

/** The flag glyph at `x` in the row whose top is `y0`. */
function traceFlag(ctx: CanvasRenderingContext2D, t: TimelineTokens, x: number, y0: number): void {
  const top = y0 + t.clipInset;
  const bottom = y0 + t.rowH - t.clipInset;
  const p = pennant(t);
  ctx.beginPath();
  ctx.moveTo(x, bottom);
  ctx.lineTo(x, top);
  ctx.lineTo(x + p.w, top + p.h / 2);
  ctx.lineTo(x + t.lineW, top + p.h);
  ctx.lineTo(x + t.lineW, bottom);
  ctx.closePath();
}

/** One marker glyph (a collapsed row) at `x` on the row centre `yc`, in `fill`. */
export function drawMarker(
  ctx: CanvasRenderingContext2D,
  t: TimelineTokens,
  _k: RowKey,
  x: number,
  yc: number,
  fill: string,
): void {
  traceFlag(ctx, t, x, yc - t.rowH / 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

export type MarkerRowInput = {
  /** The event row's markers (`Row.keys`, list order = tick order). */
  keys: readonly RowKey[];
  /** The visible ones (a sub-range of `keys`, same objects). */
  visible: readonly RowKey[];
  viewport: Viewport;
  y0: number;
  /** Lane width (px): the last label is clipped here. */
  width: number;
  duration: number;
  picked: (k: RowKey) => boolean;
  invalid: boolean;
  known: ReadonlySet<string> | null;
  /** Keys closer than this (px) to the last drawn one are skipped unless picked. */
  minPx: number;
};

/** The colour of a marker (selection > warning > marker). */
export function markerFill(
  t: TimelineTokens,
  k: RowKey,
  picked: boolean,
  invalid: boolean,
  known: ReadonlySet<string> | null,
): string {
  if (picked) return invalid ? t.invalid : t.keySelected;
  if (known && k.event !== undefined && !known.has(k.event)) return t.markerWarn ?? t.invalid;
  return t.marker;
}

/** Draw an event row's markers with their names; returns how many were drawn. */
export function drawMarkerRow(
  ctx: CanvasRenderingContext2D,
  t: TimelineTokens,
  s: MarkerRowInput,
): number {
  let drawn = 0;
  let lastX = -Infinity;
  const p = pennant(t);
  const textGap = t.keyR;
  ctx.font = t.font;
  ctx.textBaseline = 'middle';
  for (const k of s.visible) {
    const x = tickToX(s.viewport, k.tick);
    const picked = s.picked(k);
    if (!picked && x - lastX < s.minPx) continue;
    lastX = x;
    drawn++;
    const after = k.tick > s.duration;
    if (after) ctx.globalAlpha = AFTER_END_ALPHA;
    const fill = markerFill(t, k, picked, s.invalid, s.known);
    traceFlag(ctx, t, x, s.y0);
    ctx.fillStyle = fill;
    ctx.fill();
    // the name, clipped at the next marker (or the lane's end)
    const next = s.keys[k.index + 1];
    const right = next ? tickToX(s.viewport, next.tick) : s.width;
    const left = x + p.w + textGap / 2;
    if (k.event && right - left > textGap) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, s.y0, right - textGap / 2 - left, t.rowH);
      ctx.clip();
      ctx.fillStyle = picked || fill !== t.marker ? fill : (t.markerText ?? t.rulerFg);
      ctx.fillText(k.event, left, s.y0 + t.clipInset + p.h / 2);
      ctx.restore();
    }
    if (after) ctx.globalAlpha = 1;
  }
  return drawn;
}
