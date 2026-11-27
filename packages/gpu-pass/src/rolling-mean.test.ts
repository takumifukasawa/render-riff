import { describe, expect, it } from 'vitest';
import { createRollingMean, pushRollingMean, rollingMeanCount } from './rolling-mean';

describe('RollingMean', () => {
  it('averages the samples seen so far until the window fills', () => {
    const m = createRollingMean(4);
    expect(pushRollingMean(m, 2)).toBe(2);
    expect(pushRollingMean(m, 4)).toBe(3);
    expect(rollingMeanCount(m)).toBe(2);
  });

  it('drops the oldest sample once full', () => {
    const m = createRollingMean(3);
    [1, 2, 3].forEach((v) => pushRollingMean(m, v));
    expect(pushRollingMean(m, 10)).toBeCloseTo((2 + 3 + 10) / 3);
    expect(pushRollingMean(m, 10)).toBeCloseTo((3 + 10 + 10) / 3);
    expect(rollingMeanCount(m)).toBe(3);
    expect(m.last).toBe(10);
  });

  it('recovers a sub-step value from quantised readings', () => {
    const step = 0.065;
    const m = createRollingMean(16);
    let mean = 0;
    // true cost 0.02 ms: quantised readings are 0 mostly, one step now and then
    for (let i = 0; i < 64; i++) mean = pushRollingMean(m, i % 3 === 0 ? step : 0);
    expect(mean).toBeGreaterThan(0.01);
    expect(mean).toBeLessThan(0.03);
  });

  it('size 1 is the raw reading', () => {
    const m = createRollingMean(1);
    pushRollingMean(m, 5);
    expect(pushRollingMean(m, 7)).toBe(7);
  });

  it('rejects a bad size', () => {
    expect(() => createRollingMean(0)).toThrow();
  });
});
