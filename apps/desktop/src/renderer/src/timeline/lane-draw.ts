/**
 * Timeline panel painters (TB7a): the ruler and the clip lanes on a 2D canvas, from the view model.
 * Only what is on screen is drawn: rows in the scroll window, clips overlapping the visible tick
 * range, keys of that range (two binary searches per row, memoised). Colours and sizes come in
 * through `TimelineTokens` (read from the tokens by the kit canvas), never literals.
 * CA0 (decision 0037): event markers are drawn by `lane-markers.ts`, the tempo grid by
 * `lane-grid.ts`, the audio waveform (a pinned row) from `waveform.ts`.
 */
import { drawEndLine, type TimelineTokens } from '../kit';
import {
  createVisibleMemo,
  beatRulerTicks,
  rulerTicks,
  tickToX,
  visibleTickRange,
  xToTick,
  type FlatRow,
  type RowClip,
  type Viewport,
} from './view-model';
import { visibleRowWindow } from './panel-model';
import { rowKeyDrawId } from './edit-selection';
import { traceKeyGlyph } from './key-glyph';
import { drawLaneGrid, type LaneGrid } from './lane-grid';
import { drawMarker, drawMarkerRow, type LaneMarkerInfo } from './lane-markers';
import type { FrameRate, TimelineTempo } from '@render-riff/timeline';

export type VisibleMemo = ReturnType<typeof createVisibleMemo>;

export type LaneScene = {
  rows: readonly FlatRow[];
  viewport: Viewport;
  scrollTop: number;
  /** Timeline length in ticks (the end line). */
  duration: number;
  memo: VisibleMemo;
  /** TB7b: what the editing marks (absent: nothing selected). */
  marks?: LaneMarks;
  /** The tempo grid's lines (0037 §4.3; absent: no tempo). */
  grid?: LaneGrid;
  /** CA7: the names each event track's entity handles (absent: none known, nothing warns). */
  markers?: LaneMarkerInfo;
};

/** TB7b: selected keys (`rowKeyDrawId`) and clips (`<track>/<clip>`); `invalid`: the drag is at a position it cannot apply. */
export type LaneMarks = {
  keys: ReadonlySet<string>;
  clips: ReadonlySet<string>;
  invalid: boolean;
};

/** Keys nearer than this (px) to the last drawn one in a row are not drawn again (decimation). */
export const KEY_MIN_PX = 2;

/** Opacity of the clip-range tint on a channel row (CE2). */
const TINT_ALPHA = 0.35;

/** LS2a (Q-LS2 a): opacity of the keys of later loop cycles (ghosts). */
export const GHOST_ALPHA = 0.35;
/** LS2a: cycle dividers closer than this (px) are not drawn. */
export const DIVIDER_MIN_PX = 4;
/** LS2a: the speed label (`×1.5`) is drawn on bars at least this wide (px). */
export const SPEED_LABEL_MIN_PX = 28;

/**
 * LS2a: a line at each loop cycle start inside the clip (`start + n·loop/speed`, n >= 1). Also the
 * Curves view's dividers (LS2b), across the whole canvas.
 */
export function drawCycleDividers(
  ctx: CanvasRenderingContext2D,
  t: TimelineTokens,
  v: Viewport,
  c: Pick<RowClip, 'start' | 'duration' | 'cycleTicks'>,
  top: number,
  bottom: number,
  w: number,
): void {
  if (c.cycleTicks <= 0 || c.cycleTicks * v.pxPerTick < DIVIDER_MIN_PX) return;
  const end = c.start + c.duration;
  let n = Math.max(1, Math.floor((xToTick(v, 0) - c.start) / c.cycleTicks));
  ctx.strokeStyle = t.clipEdge;
  ctx.lineWidth = t.lineW;
  ctx.beginPath();
  for (; ; n++) {
    const tick = c.start + n * c.cycleTicks;
    if (tick >= end) break;
    const x = tickToX(v, tick);
    if (x > w) break;
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
  }
  ctx.stroke();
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
    const yc = y0 + t.rowH / 2;
    if (fr.drawTint) {
      // CE2: a channel row shows its clip range as a faint tint under its keys
      ctx.fillStyle = t.clipFill;
      ctx.globalAlpha = TINT_ALPHA;
      for (const c of s.memo.clips(fr.row, range.start, range.end)) {
        const x0 = tickToX(s.viewport, c.start);
        ctx.fillRect(x0, y0, tickToX(s.viewport, c.start + c.duration) - x0, t.rowH - t.lineW);
      }
      ctx.globalAlpha = 1;
      for (const c of s.memo.clips(fr.row, range.start, range.end))
        drawCycleDividers(ctx, t, s.viewport, c, y0, y0 + t.rowH - t.lineW, w);
    }
    for (const c of fr.drawClips ? s.memo.clips(fr.row, range.start, range.end) : []) {
      const x0 = tickToX(s.viewport, c.start);
      const x1 = tickToX(s.viewport, c.start + c.duration);
      const top = y0 + t.clipInset;
      const bh = t.rowH - 2 * t.clipInset;
      ctx.fillStyle = t.clipFill;
      ctx.fillRect(x0, top, x1 - x0, bh);
      const picked = !!s.marks?.clips.has(`${c.trackId}/${c.id}`);
      ctx.strokeStyle = picked ? (s.marks!.invalid ? t.invalid : t.clipSelected) : t.clipEdge;
      ctx.lineWidth = picked ? 2 * t.lineW : t.lineW;
      ctx.strokeRect(x0, top, x1 - x0, bh);
      ctx.lineWidth = t.lineW;
      drawCycleDividers(ctx, t, s.viewport, c, top, top + bh, w);
      if (c.speed !== 1 && x1 - x0 >= SPEED_LABEL_MIN_PX) {
        ctx.font = t.font;
        ctx.textBaseline = 'top';
        ctx.fillStyle = t.clipEdge;
        ctx.fillText(`×${c.speed}`, Math.max(x0, 0) + 3, top + 1);
      }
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
    if (fr.drawKeys && fr.row.kind === 'event' && fr.row.trackId !== null) {
      // CA7 (0037 §5.5): flags with their names, warning / after-end looks
      const marks = s.marks;
      drawnKeys += drawMarkerRow(ctx, t, {
        keys: fr.row.keys,
        visible: s.memo.keys(fr.row, range.start - margin, range.end + margin),
        viewport: s.viewport,
        y0,
        width: w,
        duration: s.duration,
        picked: (k) => !!marks?.keys.has(rowKeyDrawId(k)),
        invalid: !!marks?.invalid,
        known: s.markers?.known(fr.row.trackId) ?? null,
        minPx: KEY_MIN_PX,
      });
      continue;
    }
    // RB2 (L4): at fit-all thousands of keys share a few pixels: a key closer than KEY_MIN_PX to
    // the last one drawn in the row is skipped (a selected key is always drawn)
    let lastX = -Infinity;
    for (const k of fr.drawKeys
      ? s.memo.keys(fr.row, range.start - margin, range.end + margin)
      : []) {
      const x = tickToX(s.viewport, k.tick);
      const picked = !!s.marks?.keys.has(rowKeyDrawId(k));
      if (!picked && x - lastX < KEY_MIN_PX) continue;
      lastX = x;
      const pickedFill = s.marks?.invalid ? t.invalid : t.keySelected;
      drawnKeys++;
      if (k.kind === 'marker') {
        drawMarker(ctx, t, k, x, yc, picked ? pickedFill : t.marker);
        continue;
      }
      // RC6: the glyph by interpolation (left half = the segment entered, right half = the one left)
      traceKeyGlyph(ctx, k.glyphLeft, k.glyphRight, x, yc, t.keyR);
      ctx.fillStyle = picked ? pickedFill : t.key;
      ctx.fill();
      ctx.strokeStyle = t.keyEdge;
      ctx.lineWidth = t.lineW;
      ctx.stroke();
    }
    // LS2a (Q-LS2 a): later loop cycles, faint and never selected
    if (fr.drawKeys && fr.row.ghosts.length > 0) {
      ctx.globalAlpha = GHOST_ALPHA;
      let gx = -Infinity;
      for (const k of s.memo.ghosts(fr.row, range.start - margin, range.end + margin)) {
        const x = tickToX(s.viewport, k.tick);
        if (x - gx < KEY_MIN_PX) continue;
        gx = x;
        drawnKeys++;
        traceKeyGlyph(ctx, k.glyphLeft, k.glyphRight, x, yc, t.keyR);
        ctx.fillStyle = t.key;
        ctx.fill();
        ctx.strokeStyle = t.keyEdge;
        ctx.lineWidth = t.lineW;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }
  drawLaneGrid(ctx, w, h, t, s.viewport, s.grid);
  const xe = tickToX(s.viewport, s.duration);
  // TP1: the time after the end is shaded and the end line is dashed (the playhead is solid red)
  drawEndLine(ctx, t, xe, w, h);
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
  /** TB7b: the end line (the duration handle) in editing; absent = none. */
  endTick?: number,
  /** CA6: the Beats unit draws bar / beat ticks instead of frame ticks (0037 §4.3). */
  beats?: { tempo: TimelineTempo; tickResolution: number },
): void {
  ctx.fillStyle = t.rulerBg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = t.rulerTick;
  ctx.fillRect(0, h - t.lineW, w, t.lineW);
  const ticks = beats
    ? beatRulerTicks(v, w, beats.tempo, beats.tickResolution)
    : rulerTicks(v, w, ticksPerFrame, displayRate);
  for (const k of ticks) {
    const len = k.major ? t.tickMajor : t.tickMinor;
    ctx.fillRect(Math.round(k.x), h - t.lineW - len, t.lineW, len);
  }
  if (endTick !== undefined) {
    const xe = tickToX(v, endTick);
    if (xe < w) {
      ctx.fillStyle = t.afterEnd;
      ctx.fillRect(Math.max(0, xe), 0, w - Math.max(0, xe), h);
    }
    if (xe >= 0 && xe <= w) {
      ctx.fillStyle = t.end;
      ctx.fillRect(xe - t.lineW, 0, 2 * t.lineW, h);
    }
  }
}
