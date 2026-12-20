import { describe, expect, it } from 'vitest';
import {
  evaluationTicks,
  framesToTicks,
  frameLockedTicks,
  INT32_MAX,
  INT32_MIN,
  isTick,
  secondsToTicks,
  snapTicksToFrame,
  ticksPerFrame,
  ticksToFrames,
  ticksToSeconds,
  ticksPerBeat,
  beatTick,
  barBeatAt,
  barBeatTick,
  formatBarBeat,
  snapTickToBeat,
} from './ticks';
import { DEFAULT_DISPLAY_RATE, DEFAULT_TICK_RESOLUTION } from './types';

describe('ticksPerFrame (0028 §1)', () => {
  it('24000 ticks/s at 60/1 -> 400', () => {
    expect(ticksPerFrame(DEFAULT_TICK_RESOLUTION, DEFAULT_DISPLAY_RATE)).toBe(400);
  });
  it('NTSC 30000/1001 at 24000 -> 800.8 is not integral: rejected', () => {
    expect(ticksPerFrame(24_000, { num: 30_000, den: 1001 })).toBeUndefined();
  });
  it('NTSC 30000/1001 at 30000 ticks/s -> 1001', () => {
    expect(ticksPerFrame(30_000, { num: 30_000, den: 1001 })).toBe(1001);
  });
  it('7 fps at 24000 is not integral: rejected', () => {
    expect(ticksPerFrame(24_000, { num: 7, den: 1 })).toBeUndefined();
  });
  it('bad inputs are rejected', () => {
    expect(ticksPerFrame(0, { num: 60, den: 1 })).toBeUndefined();
    expect(ticksPerFrame(24_000, { num: 0, den: 1 })).toBeUndefined();
    expect(ticksPerFrame(24_000, { num: 60, den: 0 })).toBeUndefined();
    expect(ticksPerFrame(24_000.5, { num: 60, den: 1 })).toBeUndefined();
    expect(ticksPerFrame(-24_000, { num: -60, den: 1 })).toBeUndefined();
    // a tick count per frame beyond int32
    expect(ticksPerFrame(INT32_MAX, { num: 1, den: 2 })).toBeUndefined();
  });
});

describe('isTick: integer in int32', () => {
  it('accepts the bounds, rejects one past them, fractions and non-finite', () => {
    expect(isTick(0)).toBe(true);
    expect(isTick(INT32_MAX)).toBe(true);
    expect(isTick(INT32_MIN)).toBe(true);
    expect(INT32_MAX).toBe(2 ** 31 - 1);
    expect(INT32_MIN).toBe(-(2 ** 31));
    expect(isTick(INT32_MAX + 1)).toBe(false);
    expect(isTick(INT32_MIN - 1)).toBe(false);
    expect(isTick(1.5)).toBe(false);
    expect(isTick(Number.NaN)).toBe(false);
    expect(isTick(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isTick('1')).toBe(false);
  });
});

describe('conversions (0028 §1)', () => {
  const res = DEFAULT_TICK_RESOLUTION;
  const tpf = 400;
  it('ticks <-> seconds, unrounded', () => {
    expect(ticksToSeconds(24_000, res)).toBe(1);
    expect(ticksToSeconds(12_000, res)).toBe(0.5);
    expect(secondsToTicks(1.5, res)).toBe(36_000);
    expect(secondsToTicks(1 / 48_000, res)).toBe(0.5);
  });
  it('ticks <-> frames, unrounded', () => {
    expect(ticksToFrames(400, tpf)).toBe(1);
    expect(ticksToFrames(600, tpf)).toBe(1.5);
    expect(framesToTicks(60, tpf)).toBe(24_000);
    expect(framesToTicks(0.25, tpf)).toBe(100);
  });
  it('seconds -> frames through ticks: 1 s = 60 frames', () => {
    expect(ticksToFrames(secondsToTicks(1, res), tpf)).toBe(60);
  });
  it('frameLocked floors to the display frame start', () => {
    expect(frameLockedTicks(799.9, tpf)).toBe(400);
    expect(frameLockedTicks(800, tpf)).toBe(800);
    expect(frameLockedTicks(-1, tpf)).toBe(-400);
    expect(evaluationTicks(799.9, 'frameLocked', tpf)).toBe(400);
    expect(evaluationTicks(799.9, 'subFrame', tpf)).toBe(799.9);
  });
  it('snap rounds to the nearest display frame', () => {
    expect(snapTicksToFrame(199, tpf)).toBe(0);
    expect(snapTicksToFrame(200, tpf)).toBe(400);
    expect(snapTicksToFrame(1001, tpf)).toBe(1200);
  });
  it('int32 range in seconds at the default resolution is about 24.8 hours', () => {
    expect(ticksToSeconds(INT32_MAX, res) / 3600).toBeGreaterThan(24.8);
  });
});

describe('tempo grid (0037 §4.2)', () => {
  const RES = 24_000;
  it('beat n tick = round(offset + n × 60 / bpm × res) at 128, 174, 99.5 BPM', () => {
    const t128 = { bpm: 128 };
    expect(ticksPerBeat(t128, RES)).toBe(11_250);
    expect([0, 1, 2, 4].map((n) => beatTick(t128, RES, n))).toEqual([0, 11_250, 22_500, 45_000]);
    const t174 = { bpm: 174 };
    expect([1, 2, 3].map((n) => beatTick(t174, RES, n))).toEqual([8276, 16_552, 24_828]);
    const t995 = { bpm: 99.5, offset: 100 };
    expect([0, 1, 2].map((n) => beatTick(t995, RES, n))).toEqual([100, 14_572, 29_045]);
  });

  it('the grid continues before offset; bars there are 0, -1, ...', () => {
    const t = { bpm: 120, offset: 48_000 }; // a beat = 12 000 ticks, bar 1 beat 1 at 48 000
    expect(beatTick(t, RES, -1)).toBe(36_000);
    expect(barBeatAt(t, RES, 48_000)).toEqual({ bar: 1, beat: 1, beatIndex: 0, fraction: 0 });
    expect(barBeatAt(t, RES, 36_000)).toEqual({ bar: 0, beat: 4, beatIndex: -1, fraction: 0 });
    expect(barBeatAt(t, RES, 0)).toEqual({ bar: 0, beat: 1, beatIndex: -4, fraction: 0 });
    expect(barBeatAt(t, RES, -1)).toMatchObject({ bar: -1, beat: 4, beatIndex: -5 });
    expect(barBeatTick(t, RES, 0, 4)).toBe(36_000);
    expect(barBeatTick(t, RES, -1, 1)).toBe(-48_000);
  });

  it('tick <-> bar.beat (1-based), beatsPerBar, fraction inside the beat', () => {
    const t = { bpm: 128, beatsPerBar: 3 };
    expect(barBeatTick(t, RES, 17, 3)).toBe(beatTick(t, RES, 16 * 3 + 2));
    const tick = barBeatTick(t, RES, 17, 3);
    expect(barBeatAt(t, RES, tick)).toEqual({ bar: 17, beat: 3, beatIndex: 50, fraction: 0 });
    expect(barBeatAt(t, RES, tick + 5625)).toEqual({
      bar: 17,
      beat: 3,
      beatIndex: 50,
      fraction: 0.5,
    });
    expect(formatBarBeat(t, RES, tick + 5625)).toBe('17.3');
    expect(formatBarBeat({ bpm: 120, offset: 48_000 }, RES, 36_000)).toBe('0.4');
  });

  it('bar.beat follows the rounded beat ticks (174 BPM: beat 1 at 8276)', () => {
    const t = { bpm: 174 };
    expect(barBeatAt(t, RES, 8275)).toMatchObject({ bar: 1, beat: 1, beatIndex: 0 });
    expect(barBeatAt(t, RES, 8276)).toEqual({ bar: 1, beat: 2, beatIndex: 1, fraction: 0 });
    expect(barBeatAt(t, RES, 16_551)).toMatchObject({ beatIndex: 1 });
    expect(barBeatAt(t, RES, 16_552)).toMatchObject({ beatIndex: 2, fraction: 0 });
    // every rounded beat tick maps back to its beat, also far out and before offset
    for (let n = -400; n <= 400; n += 7) {
      expect(
        barBeatAt({ bpm: 99.5, offset: 333 }, RES, beatTick({ bpm: 99.5, offset: 333 }, RES, n)),
      ).toMatchObject({ beatIndex: n, fraction: 0 });
    }
  });

  it('snaps to the nearest quarter beat, rounded to a tick', () => {
    const t = { bpm: 128 }; // quarter = 2812.5 ticks
    expect(snapTickToBeat(t, RES, 0)).toBe(0);
    expect(snapTickToBeat(t, RES, 1400)).toBe(0);
    expect(snapTickToBeat(t, RES, 1500)).toBe(2813); // round(2812.5)
    expect(snapTickToBeat(t, RES, 11_000)).toBe(11_250);
    expect(snapTickToBeat(t, RES, 11_000, 1)).toBe(11_250);
    expect(snapTickToBeat(t, RES, 5000, 1)).toBe(0);
    // before offset
    expect(snapTickToBeat({ bpm: 120, offset: 48_000 }, RES, 44_900)).toBe(45_000);
    // a snapped tick snaps to itself
    for (let k = -50; k < 50; k++) {
      const s = snapTickToBeat({ bpm: 174, offset: 7 }, RES, k * 1999);
      expect(snapTickToBeat({ bpm: 174, offset: 7 }, RES, s)).toBe(s);
      expect(Number.isInteger(s)).toBe(true);
    }
  });
});
