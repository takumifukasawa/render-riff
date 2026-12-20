import { describe, expect, it } from 'vitest';
import {
  attributeOverVsyncs,
  classifyVsyncs,
  clockOffset,
  intervalsOfTicks,
  medianOf,
  tickAfter,
} from './vsync.mjs';

const V = 8.3; // 120 Hz

describe('classifyVsyncs (Q96 / F407)', () => {
  it('16.6 ms at an 8.3 ms vsync is 2 vsyncs: logged, not over', () => {
    const r = classifyVsyncs([V, 16.6], V);
    expect(r.twoVsync).toEqual([16.6]);
    expect(r.over).toEqual([]);
  });
  it('17.0 ms (jitter) is still 2 vsyncs', () => {
    const r = classifyVsyncs([V, 17.0, 18.9], V);
    expect(r.twoVsync).toEqual([17.0, 18.9]);
    expect(r.over).toEqual([]);
  });
  it('20.9 ms is 3 vsyncs and fails', () => {
    const r = classifyVsyncs([V, 20.9], V);
    expect(r.over).toEqual([20.9]);
    expect(r.twoVsync).toEqual([]);
  });
  it('boundaries: 1.5x is 1 vsync, 2.5x is 2 vsyncs, above 2.5x is over', () => {
    const r = classifyVsyncs([1.5 * V, 1.5 * V + 0.01, 2.5 * V, 2.5 * V + 0.01], V);
    expect(r.twoVsync).toEqual([1.5 * V + 0.01, 2.5 * V]);
    expect(r.over).toEqual([2.5 * V + 0.01]);
  });
  it('defaults the vsync to the median of the intervals', () => {
    const r = classifyVsyncs([8, 8, 8, 8, 17, 30]);
    expect(r.vsync).toBe(8);
    expect(r.twoVsync).toEqual([17]);
    expect(r.over).toEqual([30]);
  });
  it('medianOf', () => {
    expect(medianOf([3, 1, 2])).toBe(2);
    expect(medianOf([])).toBe(0);
  });
});

describe('attributeOverVsyncs (decision 0026, CS05)', () => {
  // ticks every V ms from 1000, with one gap of `gap` ms starting at tick index `at`
  const ticksWithGap = (n, at, gap) => {
    const t = [];
    let x = 1000;
    for (let i = 0; i < n; i++) {
      t.push(x);
      x += i === at ? gap : V;
    }
    return t;
  };

  it('an over-2-vsync interval inside the action fails', () => {
    const ticks = ticksWithGap(40, 10, 30); // gap [1083, 1113]
    const r = attributeOverVsyncs(intervalsOfTicks(ticks), [[1080, 1200]], V);
    expect(r.failing).toHaveLength(1);
    expect(r.failing[0].ms).toBeCloseTo(30, 6);
    expect(r.failing[0].fromAction).toBe(0);
    expect(r.failing[0].action).toBe(0);
    expect(r.outside).toEqual([]);
  });

  it('an over-2-vsync interval outside every action is recorded, not failed', () => {
    const ticks = ticksWithGap(40, 10, 30); // gap [1083, 1113]
    const r = attributeOverVsyncs(intervalsOfTicks(ticks), [[1200, 1250]], V);
    expect(r.failing).toEqual([]);
    expect(r.outside).toHaveLength(1);
    expect(r.outside[0].ms).toBeCloseTo(30, 6);
    // ends 87 ms before the action starts
    expect(r.outside[0].fromAction).toBeCloseTo(-87, 6);
    expect(r.outside[0].action).toBe(0);
  });

  it('distance after an action is positive (from the action end)', () => {
    const r = attributeOverVsyncs([{ start: 1300, end: 1330 }], [[1000, 1250]], V);
    expect(r.outside[0].fromAction).toBe(50);
  });

  it('2-vsync intervals are neither failing nor recorded (the threshold is unchanged)', () => {
    const r = attributeOverVsyncs(
      [
        { start: 0, end: 2.5 * V },
        { start: 100, end: 100 + 2.5 * V + 0.01 },
      ],
      [[0, 200]],
      V,
    );
    expect(r.failing.map((x) => x.start)).toEqual([100]);
    expect(r.outside).toEqual([]);
  });

  it('boundaries: touching an action edge is outside, overlapping by any amount is inside', () => {
    const iv = [
      { start: 970, end: 1000 }, // ends at the action start
      { start: 1100, end: 1130 }, // starts at the action end
      { start: 971, end: 1000.001 }, // overlaps the start
      { start: 1099.999, end: 1130 }, // overlaps the end
      { start: 1010, end: 1040 }, // inside
      { start: 950, end: 1150 }, // contains the action
    ];
    const r = attributeOverVsyncs(iv, [[1000, 1100]], V);
    expect(r.outside.map((x) => x.start)).toEqual([970, 1100]);
    expect(r.outside.map((x) => x.fromAction)).toEqual([0, 0]);
    expect(r.failing.map((x) => x.start)).toEqual([971, 1099.999, 1010, 950]);
  });

  it('several actions: each interval is attributed to the action it overlaps or the nearest one', () => {
    const iv = [
      { start: 1050, end: 1080 }, // in action 0
      { start: 1400, end: 1430 }, // between: 200 after action 0, 70 before action 1
      { start: 1520, end: 1550 }, // in action 1
      { start: 2000, end: 2040 }, // 300 after action 1
    ];
    const r = attributeOverVsyncs(
      iv,
      [
        [1000, 1200],
        [1500, 1700],
      ],
      V,
    );
    expect(r.failing.map((x) => [x.start, x.action])).toEqual([
      [1050, 0],
      [1520, 1],
    ]);
    expect(r.outside.map((x) => [x.start, x.action, x.fromAction])).toEqual([
      [1400, 1, -70],
      [2000, 1, 300],
    ]);
  });

  it('an action with no known end (Infinity) covers everything after its start', () => {
    const r = attributeOverVsyncs([{ start: 5000, end: 5030 }], [[1000, Infinity]], V);
    expect(r.failing).toHaveLength(1);
  });

  it('no actions: nothing fails, every over interval is recorded with no action', () => {
    const r = attributeOverVsyncs([{ start: 0, end: 30 }], [], V);
    expect(r.failing).toEqual([]);
    expect(r.outside).toEqual([{ start: 0, end: 30, ms: 30, action: null, fromAction: null }]);
  });
});

describe('intervalsOfTicks / tickAfter / clockOffset (CS05)', () => {
  it('intervalsOfTicks pairs consecutive ticks', () => {
    expect(intervalsOfTicks([1, 3, 7])).toEqual([
      { start: 1, end: 3, ms: 2 },
      { start: 3, end: 7, ms: 4 },
    ]);
    expect(intervalsOfTicks([5])).toEqual([]);
  });

  it('tickAfter: the n-th tick after the first tick at or after `at`', () => {
    const t = [0, 10, 20, 30, 40, 50, 60, 70, 80];
    expect(tickAfter(t, 15, 6)).toBe(80); // first >= 15 is 20, +6 frames = 80
    expect(tickAfter(t, 20, 6)).toBe(80);
    expect(tickAfter(t, 0, 0)).toBe(0);
  });

  it('tickAfter: not enough ticks (or `at` unknown) gives Infinity (the action runs to the end)', () => {
    expect(tickAfter([0, 10, 20], 15, 6)).toBe(Infinity);
    expect(tickAfter([0, 10], 100, 0)).toBe(Infinity);
    expect(tickAfter([0, 10], null, 0)).toBe(Infinity);
  });

  it('clockOffset uses the sample with the shortest round trip; err is half of it', () => {
    // other clock = this clock + 5
    const r = clockOffset([
      { before: 100, other: 108, after: 106 }, // rtt 6 -> offset 5
      { before: 200, other: 206, after: 202 }, // rtt 2 -> offset 5
      { before: 300, other: 320, after: 340 }, // rtt 40
    ]);
    expect(r.offset).toBe(5);
    expect(r.err).toBe(1);
  });

  it('clockOffset with no samples throws (never compare unaligned clocks)', () => {
    expect(() => clockOffset([])).toThrow();
  });
});
