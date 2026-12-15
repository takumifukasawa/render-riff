/**
 * Timeline panel view model, hit test (decision 0029 §7). A pointer position over the lane area
 * resolves to one target. Priority: key / marker > ease handle > clip edge > clip body > empty
 * lane. Tolerances are in px. Keys and clips of a row count only when the row hits them
 * (`FlatRow.hitKeys` / `hitClips`, CE2: a channel row has keys only, its tint is empty lane). Ease handles sit in the top band of the row
 * lane at `start + easeIn` / `end - easeOut`; edges are the clip start / end; a narrow clip
 * shrinks its edge tolerance to a third of its width so the body stays reachable.
 */
import { tickToX, xToTick, type Viewport } from './view-model-time';
import type { FlatRow, RowClip, RowKey } from './view-model-rows';

export type HitTolerances = {
  /** Horizontal reach of a key / marker. */
  keyPx: number;
  /** Horizontal reach of a clip edge. */
  edgePx: number;
  /** Horizontal reach of an ease handle. */
  handlePx: number;
  /** Height of the handle band at the top of a row, as a fraction of the row height. */
  handleBand: number;
};

/** UX3: reach of a clip edge to each side (a 12 px zone), AE-like trim. */
export const CLIP_EDGE_PX = 6;
/**
 * UX3: an ease handle takes the top band from the clip edge only when its clip is at least this
 * wide (px) and the ease is > 0; narrower clips keep the edge (a clip with no ease has no handle).
 */
export const HANDLE_MIN_CLIP_PX = 24;

export const DEFAULT_HIT_TOLERANCES: HitTolerances = {
  keyPx: 6,
  edgePx: CLIP_EDGE_PX,
  handlePx: 6,
  handleBand: 0.5,
};

export type HitResult =
  | { kind: 'key'; row: FlatRow; key: RowKey }
  | { kind: 'ease-handle'; row: FlatRow; clip: RowClip; side: 'in' | 'out' }
  | { kind: 'clip-edge'; row: FlatRow; clip: RowClip; side: 'start' | 'end' }
  | { kind: 'clip-body'; row: FlatRow; clip: RowClip }
  | { kind: 'empty'; row: FlatRow | null; tick: number };

export type HitInput = {
  rows: readonly FlatRow[];
  viewport: Viewport;
  /** Height of every row in px. */
  rowHeight: number;
  /** Point in lane coordinates: x from the left edge of the lane, y from the top of the first row. */
  x: number;
  y: number;
  tolerances?: Partial<HitTolerances>;
};

/** Index of the first key with `tick >= t` in a sorted list. */
function lowerBound(keys: readonly RowKey[], t: number): number {
  let a = 0;
  let b = keys.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (keys[m]!.tick < t) a = m + 1;
    else b = m;
  }
  return a;
}

export function hitTest(input: HitInput): HitResult {
  const { rows, viewport, rowHeight, x, y } = input;
  const tol = { ...DEFAULT_HIT_TOLERANCES, ...input.tolerances };
  const tick = xToTick(viewport, x);
  const index = Math.floor(y / rowHeight);
  const row = y >= 0 && index < rows.length ? rows[index]! : null;
  if (!row) return { kind: 'empty', row, tick };

  // Keys: nearest within keyPx (binary search around the tick, since keys are sorted).
  const keys = row.hitKeys ? row.row.keys : [];
  if (keys.length > 0) {
    const reach = tol.keyPx / viewport.pxPerTick;
    let best: RowKey | null = null;
    let bestD = Infinity;
    for (let i = Math.max(0, lowerBound(keys, tick - reach) - 1); i < keys.length; i++) {
      const k = keys[i]!;
      if (k.tick > tick + reach) break;
      const d = Math.abs(tickToX(viewport, k.tick) - x);
      if (d <= tol.keyPx && d <= bestD) {
        best = k;
        bestD = d;
      }
    }
    if (best) return { kind: 'key', row, key: best };
  }

  const clips = row.hitClips ? row.row.clips : [];
  // UX3: a channel row's tint is empty lane, but the tint's edges still trim the clip
  const edgeClips = row.hitClips ? clips : row.row.kind === 'channel' ? row.row.clips : [];
  const inBand = y - index * rowHeight <= rowHeight * tol.handleBand;

  if (inBand) {
    let best: HitResult | null = null;
    let bestD = Infinity;
    for (const c of clips) {
      const w = c.duration * viewport.pxPerTick;
      if (w < HANDLE_MIN_CLIP_PX) continue;
      const hx: [number, 'in' | 'out'][] = [
        [tickToX(viewport, c.start + c.easeIn), 'in'],
        [tickToX(viewport, c.start + c.duration - c.easeOut), 'out'],
      ];
      for (const [px, side] of hx) {
        if ((side === 'in' ? c.easeIn : c.easeOut) <= 0) continue;
        const d = Math.abs(px - x);
        if (d <= tol.handlePx && d <= bestD) {
          best = { kind: 'ease-handle', row, clip: c, side };
          bestD = d;
        }
      }
    }
    if (best) return best;
  }

  let edge: HitResult | null = null;
  let edgeD = Infinity;
  let body: RowClip | null = null;
  for (const c of edgeClips) {
    const x0 = tickToX(viewport, c.start);
    const x1 = tickToX(viewport, c.start + c.duration);
    const reach = Math.min(tol.edgePx, (x1 - x0) / 3);
    const d0 = Math.abs(x0 - x);
    const d1 = Math.abs(x1 - x);
    if (d0 <= reach && d0 <= edgeD) {
      edge = { kind: 'clip-edge', row, clip: c, side: 'start' };
      edgeD = d0;
    }
    if (d1 <= reach && d1 <= edgeD) {
      edge = { kind: 'clip-edge', row, clip: c, side: 'end' };
      edgeD = d1;
    }
    if (row.hitClips && x >= x0 && x <= x1) body = c;
  }
  if (edge) return edge;
  if (body) return { kind: 'clip-body', row, clip: body };
  return { kind: 'empty', row, tick };
}
