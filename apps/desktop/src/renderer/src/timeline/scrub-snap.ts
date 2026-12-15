/**
 * UX7: Shift while scrubbing the ruler snaps the playhead to the nearest key, clip start / end or
 * the timeline end within a pixel radius (After Effects' current-time indicator). Pure helpers; the
 * panel feeds them the rows it shows.
 */
import type { FlatRow } from './view-model-rows';

/** The snap reach in screen pixels (not ticks: zooming in narrows it in time). */
export const SCRUB_SNAP_PX = 8;

/** Appended to the ruler's tooltip. */
export const SCRUB_SNAP_HINT = 'Shift: snap to keys';

/**
 * `tick` moved to the nearest of `points` when it lies within `radiusPx` (`pxPerTick` converts);
 * a tie goes to the earlier point. `points` need not be sorted.
 */
export function snapScrubTick(
  tick: number,
  points: readonly number[],
  pxPerTick: number,
  radiusPx: number = SCRUB_SNAP_PX,
): { tick: number; snapped: boolean } {
  let best: number | null = null;
  let bestD = Infinity;
  for (const p of points) {
    const d = Math.abs(p - tick) * pxPerTick;
    if (d > radiusPx) continue;
    if (d < bestD || (d === bestD && best !== null && p < best)) {
      best = p;
      bestD = d;
    }
  }
  return best === null ? { tick, snapped: false } : { tick: best, snapped: true };
}

export type SnapPointsInput = {
  /** The rows the panel shows (flattened). */
  rows: readonly FlatRow[];
  duration: number;
  /** Curves mode: the `trackId/curve` ids of the visible curves (their keys snap); null in Dope (the drawn keys snap). */
  curves: ReadonlySet<string> | null;
};

/** Ascending snap points: keys, clip starts / ends and the timeline end. */
export function collectSnapPoints({ rows, duration, curves }: SnapPointsInput): number[] {
  const out = new Set<number>([duration]);
  for (const f of rows) {
    if (f.drawClips || curves)
      for (const c of f.row.clips) {
        out.add(c.start);
        out.add(c.start + c.duration);
      }
    if (curves) {
      for (const k of f.row.keys)
        if (k.kind === 'key' && curves.has(`${k.trackId}/${k.curve}`)) out.add(k.tick);
    } else if (f.drawKeys) for (const k of f.row.keys) out.add(k.tick);
  }
  return [...out].sort((a, b) => a - b);
}
