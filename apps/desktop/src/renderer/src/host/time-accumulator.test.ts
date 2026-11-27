import { describe, expect, it } from 'vitest';
import { TimeAccumulator } from './time-accumulator';

const steps = (a: TimeAccumulator, dts: number[]) => dts.map((d) => a.advance(d).steps);

describe('TimeAccumulator', () => {
  it('120 Hz display, fixed dt 1/120: exactly one step per frame, also with jitter', () => {
    const a = new TimeAccumulator();
    expect(a.fixedDt).toBeCloseTo(1 / 120, 12);
    expect(steps(a, Array(240).fill(1 / 120)).every((n) => n === 1)).toBe(true);
    const jitter = [0.008, 0.0087, 0.0081, 0.0086, 0.0079, 0.0088];
    expect(steps(a, jitter)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(a.droppedSteps).toBe(0);
  });

  it('60 Hz display: two steps per frame (same simulation speed)', () => {
    const a = new TimeAccumulator();
    expect(steps(a, Array(10).fill(1 / 60))).toEqual(Array(10).fill(2));
  });

  it('144 Hz display: accumulates, about 120 steps per second, never more than 2', () => {
    const a = new TimeAccumulator();
    const s = steps(a, Array(144).fill(1 / 144));
    expect(s.reduce((x, y) => x + y, 0)).toBeGreaterThanOrEqual(119);
    expect(s.reduce((x, y) => x + y, 0)).toBeLessThanOrEqual(120);
    expect(Math.max(...s)).toBe(1);
    expect(s).toContain(0);
  });

  it('catch-up is capped at 2 steps; the rest is dropped and counted', () => {
    const a = new TimeAccumulator();
    expect(a.advance(0.1)).toEqual({ steps: 2, dropped: 10 });
    expect(a.droppedSteps).toBe(10);
    expect(a.totalSteps).toBe(2);
    // nothing carried over from the stall
    expect(a.advance(1 / 120)).toEqual({ steps: 1, dropped: 0 });
  });

  it('custom fixed dt / cap; bad input counts as no time', () => {
    const a = new TimeAccumulator({ fixedDt: 0.016, maxSteps: 3, snap: 0 });
    expect(steps(a, [0.016, 0.016, 0.008, 0.008])).toEqual([1, 1, 0, 1]);
    expect(a.advance(0.016 * 5)).toEqual({ steps: 3, dropped: 2 });
    expect(a.advance(-1)).toEqual({ steps: 0, dropped: 0 });
    expect(a.advance(Number.NaN)).toEqual({ steps: 0, dropped: 0 });
    a.advance(0.004);
    expect(a.alpha()).toBeCloseTo(0.25, 9);
    a.reset();
    expect(a.alpha()).toBe(0);
    expect(() => new TimeAccumulator({ fixedDt: 0 })).toThrow();
    expect(() => new TimeAccumulator({ maxSteps: 0 })).toThrow();
  });
});
