import { describe, expect, it } from 'vitest';
import { RollingMean } from './rolling-mean';

describe('RollingMean', () => {
  it('averages the samples seen so far until the window fills', () => {
    const m = new RollingMean(4);
    expect(m.push(2)).toBe(2);
    expect(m.push(4)).toBe(3);
    expect(m.count).toBe(2);
  });

  it('drops the oldest sample once full', () => {
    const m = new RollingMean(3);
    [1, 2, 3].forEach((v) => m.push(v));
    expect(m.push(10)).toBeCloseTo((2 + 3 + 10) / 3);
    expect(m.push(10)).toBeCloseTo((3 + 10 + 10) / 3);
    expect(m.count).toBe(3);
    expect(m.last).toBe(10);
  });

  it('recovers a sub-step value from quantised readings', () => {
    const step = 0.065;
    const m = new RollingMean(16);
    let mean = 0;
    // true cost 0.02 ms: quantised readings are 0 mostly, one step now and then
    for (let i = 0; i < 64; i++) mean = m.push(i % 3 === 0 ? step : 0);
    expect(mean).toBeGreaterThan(0.01);
    expect(mean).toBeLessThan(0.03);
  });

  it('size 1 is the raw reading', () => {
    const m = new RollingMean(1);
    m.push(5);
    expect(m.push(7)).toBe(7);
  });

  it('rejects a bad size', () => {
    expect(() => new RollingMean(0)).toThrow();
  });
});
