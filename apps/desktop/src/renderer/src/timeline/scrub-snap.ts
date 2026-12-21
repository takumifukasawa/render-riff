/**
 * UX7: Shift while scrubbing the ruler snaps the playhead to the nearest key, clip start / end or
 * the timeline end within a pixel radius (After Effects' current-time indicator). Pure helpers; the
 * panel feeds them the rows it shows.
 */
import { beatTick, ticksPerBeat, type TimelineTempo } from '@render-riff/timeline';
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
  /** 0037 §4.4: with a tempo, the bars and beats of the visible range are snap points (not quarters). */
  tempo?: TempoSnap;
  /** 0037 §4.4 / D12 hook: more snap points (CA7 passes the event markers' ticks). */
  extra?: readonly number[];
};

/** The tempo and the visible tick range whose beats / bars become snap points. */
export type TempoSnap = {
  tempo: TimelineTempo;
  tickResolution: number;
  start: number;
  end: number;
  /** Beats closer than this many px are not points (sub-pixel noise at a far zoom). */
  pxPerTick: number;
};

/** Beats narrower than this (px) are not snap points. */
export const MIN_BEAT_SNAP_PX = 2;

/** The beat ticks (bars included) in `[start, end]`; none when the beats are too dense to aim at. */
export function tempoSnapPoints(g: TempoSnap): number[] {
  const per = ticksPerBeat(g.tempo, g.tickResolution);
  if (per * g.pxPerTick < MIN_BEAT_SNAP_PX) return [];
  const off = g.tempo.offset ?? 0;
  const out: number[] = [];
  const first = Math.floor((g.start - off) / per) - 1;
  const last = Math.ceil((g.end - off) / per) + 1;
  for (let n = first; n <= last; n++) {
    const t = beatTick(g.tempo, g.tickResolution, n);
    if (t >= g.start && t <= g.end) out.push(t);
  }
  return out;
}

/** Ascending snap points: keys (and LS2a loop ghosts), clip starts / ends, the timeline end, beats and bars (with a tempo). */
export function collectSnapPoints({
  rows,
  duration,
  curves,
  tempo,
  extra,
}: SnapPointsInput): number[] {
  const out = new Set<number>([duration]);
  if (tempo) for (const t of tempoSnapPoints(tempo)) out.add(t);
  if (extra) for (const t of extra) out.add(t);
  for (const f of rows) {
    if (f.drawClips || curves)
      for (const c of f.row.clips) {
        out.add(c.start);
        out.add(c.start + c.duration);
      }
    // LS2a: a key of a clip with speed sits between ticks: its snap point is the nearest tick
    if (curves) {
      for (const k of f.row.keys)
        if (k.kind === 'key' && curves.has(`${k.trackId}/${k.curve}`)) out.add(Math.round(k.tick));
    } else if (f.drawKeys) {
      for (const k of f.row.keys) out.add(Math.round(k.tick));
      // every drawn position snaps, the faint later loop cycles too (plan f2-w2 LS)
      for (const k of f.row.ghosts) out.add(Math.round(k.tick));
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * F5 (decision 0037 §3.8): the output holds a scrubbed director paused until a `scrub: false`
 * seek arrives. When the panel unmounts or its transport changes (another timeline / director)
 * mid-drag, the pending frame that would carry the release is cancelled: send it at once.
 * Returns whether a release was sent.
 */
export function releaseHeldScrub(
  held: boolean,
  tick: number | null,
  seek: ((tick: number, scrub: boolean) => void) | null | undefined,
): boolean {
  if (!held || tick === null || !seek) return false;
  seek(tick, false);
  return true;
}
