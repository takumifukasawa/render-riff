import { describe, expect, it } from 'vitest';
import {
  burstCount,
  RateAccumulator,
  SLEEP_AFTER_S,
  SleepTimer,
  spawnCountPerFrame, createRateAccumulator, nextRateAccumulator, createSleepTimer, sleepingSleepTimer, updateSleepTimer,
} from './spawn';

describe('spawn count = round(base * Throttle^2 * dt), capped by free slots', () => {
  it('scales with Throttle squared', () => {
    expect(spawnCountPerFrame(500_000, 1, 1 / 60, 1e9)).toBe(8333);
    expect(spawnCountPerFrame(500_000, 0.5, 1 / 60, 1e9)).toBe(2083); // 8333.3 / 4
    expect(spawnCountPerFrame(500_000, 0.1, 1 / 60, 1e9)).toBe(83);
    expect(spawnCountPerFrame(500_000, 0, 1 / 60, 1e9)).toBe(0);
  });

  it('clamps Throttle to 0..1 and ignores negative inputs', () => {
    expect(spawnCountPerFrame(1000, 2, 1, 1e9)).toBe(1000);
    expect(spawnCountPerFrame(1000, -1, 1, 1e9)).toBe(0);
    expect(spawnCountPerFrame(-1000, 1, 1, 1e9)).toBe(0);
    expect(spawnCountPerFrame(1000, 1, -1, 1e9)).toBe(0);
  });

  it('caps by free slots', () => {
    expect(spawnCountPerFrame(500_000, 1, 1 / 60, 100)).toBe(100);
    expect(spawnCountPerFrame(500_000, 1, 1 / 60, 0)).toBe(0);
    expect(burstCount(76_800, 1, 98_304)).toBe(76_800);
    expect(burstCount(76_800, 1, 20_000)).toBe(20_000);
    expect(burstCount(76_800, 0.5, 1e9)).toBe(19_200);
  });

  it('the accumulator carries the remainder so low rates still spawn', () => {
    const acc = createRateAccumulator();
    let total = 0;
    for (let i = 0; i < 600; i++) total += nextRateAccumulator(acc, 10, 1, 1 / 60, 1e9);
    expect(total).toBe(100); // 10/s for 10 s; plain rounding would give 0
    const full = createRateAccumulator();
    expect(nextRateAccumulator(full, 1000, 1, 1, 10)).toBe(10);
    expect(nextRateAccumulator(full, 0, 1, 1, 1e9)).toBe(0); // no banked backlog after a cap
  });
});

describe('sleep timer (Throttle <= 0.01 for 1 s)', () => {
  it('starts asleep and wakes immediately', () => {
    const t = createSleepTimer();
    expect(sleepingSleepTimer(t)).toBe(true);
    expect(updateSleepTimer(t, 0.02, 0)).toBe(false);
  });

  it('falls asleep only after a full second at or below the threshold', () => {
    const t = createSleepTimer(false);
    expect(updateSleepTimer(t, 0.01, 0.5)).toBe(false);
    expect(updateSleepTimer(t, 0.005, 0.49)).toBe(false);
    expect(updateSleepTimer(t, 0, 0.02)).toBe(true);
    expect(SLEEP_AFTER_S).toBe(1);
  });

  it('a throttle blip above the threshold resets the timer', () => {
    const t = createSleepTimer(false);
    updateSleepTimer(t, 0, 0.9);
    updateSleepTimer(t, 0.5, 0.016);
    expect(updateSleepTimer(t, 0, 0.9)).toBe(false);
    expect(updateSleepTimer(t, 0, 0.2)).toBe(true);
  });
});
