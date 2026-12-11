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
