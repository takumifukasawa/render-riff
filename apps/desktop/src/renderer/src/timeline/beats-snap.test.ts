// CA6 (decision 0037 §4.4 / §4.5): with the Beats unit every edit snaps to a quarter beat through
// `snapEditTick`, off-frame positions keep their tick, and a timeline without a tempo is untouched.
import { beforeEach, describe, expect, it } from 'vitest';
import type { TimelineAsset } from '@render-riff/timeline';
import { addKeysAtPlayhead } from './edit-tracks';
import { clipMoveOps, clipResizeOps, durationOps, easeHandleOps } from './gesture-clips';
import { addKeyOps, keyMoveOps } from './gesture-keys';
import { gestureAsset, applyValid, TPF } from './gesture-fixtures';
import { gapClipSpan } from './key-clip';
import { setTimeUnit } from './time-unit';
import { beatSnap } from './view-model-time';

// 128 BPM at 24000 ticks/s: a quarter beat is 2812.5 ticks, so the grid points are off-frame
const withTempo = (): TimelineAsset => ({ ...gestureAsset(), tempo: { bpm: 128 } });
const QUARTER = (k: number) => Math.round(k * 2812.5);
const c1 = { trackId: 'mv', clipId: 'c1' };
const kx = (tick: number) => ({ ...c1, curve: 'transform.t:0', tick }) as never;

beforeEach(() => setTimeUnit('beats'));

describe('Beats unit: gestures', () => {
  it('a clip move lands its start on a quarter beat (off-frame kept)', () => {
    const r = clipMoveOps(withTempo(), TPF, c1, 1190)!; // 4000 + 1190 = 5190 -> quarter 2
    expect(r.value).toBe(QUARTER(2));
    expect(QUARTER(2) % TPF).not.toBe(0);
    expect(r.blocked).toBe(false);
  });
  it('the Frames unit is untouched on the same timeline', () => {
    setTimeUnit('frames');
    expect(clipMoveOps(withTempo(), TPF, c1, 1190)!.value).toBe(5200);
  });
  it('without a tempo Beats changes nothing', () => {
    expect(clipMoveOps(gestureAsset(), TPF, c1, 1190)!.value).toBe(5200);
  });
  it('clip resize, ease handle and the duration handle snap to quarters', () => {
    const a = withTempo();
    expect(clipResizeOps(a, TPF, c1, 'end', 1000)!.value).toBe(QUARTER(5)); // 13000 -> 14062.5
    expect(easeHandleOps(a, TPF, c1, 'in', 2000)!.value).toBe(QUARTER(2) - 4000); // handle 4800 + 2000
    expect(durationOps(a, TPF, 100_000)!.value).toBe(QUARTER(121));
  });
  it('a key drag moves the anchor onto a quarter beat inside its clip bounds', () => {
    const a = withTempo();
    const r = keyMoveOps(a, TPF, [kx(400)], kx(400), 1300);
    expect(r.valid).toBe(true);
    // anchor abs 4400 + 1300 = 5700 -> quarter 2 = 5625
    if (r.valid) expect(r.delta).toBe(QUARTER(2) - 4400);
  });
  it('a key at a clip edge off the beat grid does not jump when dragged outward', () => {
    const a = withTempo();
    // the key at tick 8000 sits on the clip end (abs 12000, not a quarter beat): pulling it right
    // stays put; pulling it left lands on a quarter beat
    const out = keyMoveOps(a, TPF, [kx(8000)], kx(8000), 100_000);
    expect(out.valid && out.delta).toBe(0);
    const back = keyMoveOps(a, TPF, [kx(8000)], kx(8000), -3000); // 12000 - 3000 = 9000 -> quarter 3
    expect(back.valid && back.delta).toBe(QUARTER(3) - 12000);
  });
  it('K and addKeyOps put the key on the quarter beat', () => {
    const a = withTempo();
    const r = addKeyOps(a, TPF, {
      trackId: 'mv',
      curve: { property: 'transform.t', channel: 1 } as never,
      playheadTick: 5300,
      value: 2,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const b = applyValid(a, r.ops);
      const keys = (
        b.tracks[0] as unknown as {
          clips: { id: string; curves: { channel?: number; keys: { tick: number }[] }[] }[];
        }
      ).clips[0]!.curves.find((c) => c.channel === 1)!.keys.map((k) => k.tick);
      expect(keys).toContain(QUARTER(2) - 4000);
    }
  });
  it('addKeysAtPlayhead (K) uses the beat tick, clamped inside the timeline', () => {
    const a = withTempo();
    const r = addKeysAtPlayhead(
      a,
      TPF,
      [{ trackId: 'mv', curve: { property: 'transform.t', channel: 1 } as never }] as never,
      5300,
      () => 1,
    );
    expect(r.problems).toEqual([]);
    expect(r.keys[0]!.tick + 4000).toBe(QUARTER(2));
  });
  it('+ Clip in a gap starts on a quarter beat', () => {
    const t = beatSnap({ bpm: 128 }, 24000, TPF);
    expect(gapClipSpan(0, 100_000, 5190, t, 48_000)).toEqual({
      start: QUARTER(2),
      duration: 48_000,
    });
  });
});
