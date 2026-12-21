// UX7: Shift while scrubbing snaps the playhead to keys, clip edges and the timeline end.
import { describe, expect, it, vi } from 'vitest';
import type { FlatRow, Row, RowKey } from './view-model-rows';
import {
  collectSnapPoints,
  releaseHeldScrub,
  SCRUB_SNAP_PX,
  snapScrubTick,
  tempoSnapPoints,
} from './scrub-snap';

describe('snapScrubTick', () => {
  const pts = [1000, 2000, 3000];
  it('snaps to the nearest point within the radius', () => {
    // 1 px = 10 ticks, radius 8 px = 80 ticks
    expect(snapScrubTick(1050, pts, 0.1, 8)).toEqual({ tick: 1000, snapped: true });
    expect(snapScrubTick(1950, pts, 0.1, 8)).toEqual({ tick: 2000, snapped: true });
  });
  it('does not snap outside the radius', () => {
    expect(snapScrubTick(1100, pts, 0.1, 8)).toEqual({ tick: 1100, snapped: false });
  });
  it('a tie goes to the earlier point', () => {
    expect(snapScrubTick(1500, [1000, 2000], 0.01, 8)).toEqual({ tick: 1000, snapped: true });
  });
  it('no points means no snap', () => {
    expect(snapScrubTick(500, [], 0.1, 8)).toEqual({ tick: 500, snapped: false });
  });
  it('the radius is in pixels (zoom changes the reach)', () => {
    expect(snapScrubTick(1050, pts, 0.01, 8).snapped).toBe(true); // 0.5 px away
    expect(snapScrubTick(1050, pts, 1, 8).snapped).toBe(false); // 50 px away
  });
  it('has a default radius token', () => {
    expect(SCRUB_SNAP_PX).toBe(8);
  });
});

const key = (tick: number, trackId = 't', curve = 'p:0'): RowKey => ({
  id: `${trackId}/c/${curve}/${tick}`,
  kind: 'key',
  tick,
  trackId,
  clipId: 'c',
  curve,
  index: 0,
  interpolation: null,
  glyphLeft: 'none' as never,
  glyphRight: 'none' as never,
});
const row = (keys: RowKey[], clips: Row['clips'] = []): Row =>
  ({ id: 'r', keys, ghosts: [], clips, children: [] }) as unknown as Row;
const flat = (r: Row, drawKeys = true, drawClips = true): FlatRow =>
  ({ row: r, drawKeys, drawClips }) as unknown as FlatRow;
const clip = (start: number, duration: number): Row['clips'][number] => ({
  id: 'c',
  trackId: 't',
  start,
  duration,
  easeIn: 0,
  easeOut: 0,
  preExtrapolation: 'hold',
  postExtrapolation: 'hold',
  cycleTicks: 0,
  speed: 1,
});

describe('collectSnapPoints', () => {
  it('Dope: keys and clip edges of the drawn rows, and the end', () => {
    const rows = [flat(row([key(800)], [clip(400, 1600)])), flat(row([key(9999)]), false, false)];
    expect(collectSnapPoints({ rows, duration: 4000, curves: null })).toEqual([
      400, 800, 2000, 4000,
    ]);
  });
  it('Curves: only keys of the shown curves, plus clip edges and the end', () => {
    const rows = [flat(row([key(800, 't', 'p:0'), key(1200, 't', 'p:1')], [clip(0, 2000)]))];
    expect(collectSnapPoints({ rows, duration: 4000, curves: new Set(['t/p:1']) })).toEqual([
      0, 1200, 2000, 4000,
    ]);
  });
});

describe('CA6: beats, bars and extra points', () => {
  const g = { tempo: { bpm: 120 }, tickResolution: 24000, start: 0, end: 50000, pxPerTick: 0.01 };
  it('tempoSnapPoints lists the beats in range, bars included', () => {
    expect(tempoSnapPoints(g)).toEqual([0, 12000, 24000, 36000, 48000]);
    expect(tempoSnapPoints({ ...g, start: 13000, end: 37000 })).toEqual([24000, 36000]);
  });
  it('the grid before offset is part of the points', () => {
    expect(tempoSnapPoints({ ...g, tempo: { bpm: 120, offset: 6000 } })).toEqual([
      6000, 18000, 30000, 42000,
    ]);
  });
  it('beats too dense to aim at give no points', () => {
    expect(tempoSnapPoints({ ...g, pxPerTick: 0.00001 })).toEqual([]);
  });
  it('collectSnapPoints adds beats and the extra hook (markers) to keys and the end', () => {
    const rows = [flat(row([key(800)]))];
    expect(
      collectSnapPoints({ rows, duration: 30000, curves: null, tempo: g, extra: [777] }),
    ).toEqual([0, 777, 800, 12000, 24000, 30000, 36000, 48000]);
  });
  it('a snap to a beat keeps its off-frame tick (no frame re-rounding)', () => {
    const pts = tempoSnapPoints({ ...g, tempo: { bpm: 128 } });
    const r = snapScrubTick(pts[1]! + 3, pts, 0.01, 8);
    expect(r).toEqual({ tick: pts[1], snapped: true });
    expect(Number.isInteger(r.tick)).toBe(true);
  });
});

describe('releaseHeldScrub (F5)', () => {
  it('sends one seek with scrub false at the last sent tick when a scrub is held', () => {
    const seek = vi.fn();
    expect(releaseHeldScrub(true, 480, seek)).toBe(true);
    expect(seek).toHaveBeenCalledOnce();
    expect(seek).toHaveBeenCalledWith(480, false);
  });
  it('sends nothing when no scrub is held, nothing was sent or there is no transport', () => {
    const seek = vi.fn();
    expect(releaseHeldScrub(false, 480, seek)).toBe(false);
    expect(releaseHeldScrub(true, null, seek)).toBe(false);
    expect(releaseHeldScrub(true, 480, null)).toBe(false);
    expect(seek).not.toHaveBeenCalled();
  });
});
