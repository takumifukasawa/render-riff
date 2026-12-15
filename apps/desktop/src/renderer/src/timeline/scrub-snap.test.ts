// UX7: Shift while scrubbing snaps the playhead to keys, clip edges and the timeline end.
import { describe, expect, it } from 'vitest';
import type { FlatRow, Row, RowKey } from './view-model-rows';
import { collectSnapPoints, SCRUB_SNAP_PX, snapScrubTick } from './scrub-snap';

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
  ({ id: 'r', keys, clips, children: [] }) as unknown as Row;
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
