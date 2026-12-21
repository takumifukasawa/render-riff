import { describe, expect, it } from 'vitest';
import {
  activeRectOf,
  createDynRes,
  stepDynRes,
  DYN_RES_MIN,
  DYN_RES_SETTLE_FRAMES,
  type DynRes,
} from './dyn-res';

const BUDGET = 16;
const run = (s: DynRes, ms: number | null, n: number): DynRes => {
  for (let i = 0; i < n; i++) s = stepDynRes(s, ms, BUDGET);
  return s;
};

describe('dyn-res controller', () => {
  it('starts at 1.0', () => expect(createDynRes().scale).toBe(1));

  it('lowers one step after 10 consecutive frames above 90 % of the budget', () => {
    expect(run(createDynRes(), 15, 9).scale).toBe(1);
    expect(run(createDynRes(), 15, 10).scale).toBe(0.95);
    expect(run(createDynRes(), 15, 20).scale).toBe(0.95);
    expect(run(createDynRes(), 15, 20 + DYN_RES_SETTLE_FRAMES).scale).toBe(0.9);
  });

  it('T419R: after a step the input window settles before it counts again (no double step)', () => {
    // the input is a rolling mean over the last 16 frames: right after a step it still carries
    // the old scale's cost. A constant over-budget mean must not lower twice inside the window.
    expect(DYN_RES_SETTLE_FRAMES).toBe(16);
    const s = run(createDynRes(), 15, 10);
    expect(s.scale).toBe(0.95);
    expect(run(s, 15, DYN_RES_SETTLE_FRAMES + 9).scale).toBe(0.95);
    expect(run(s, 15, DYN_RES_SETTLE_FRAMES + 10).scale).toBe(0.9);
    // a mean that drops inside the band once the window refilled keeps the scale
    let t = run(s, 15, DYN_RES_SETTLE_FRAMES - 1);
    t = run(t, 12, 200);
    expect(t.scale).toBe(0.95);
    // raising after a step also waits for the window
    const up = run(s, 5, DYN_RES_SETTLE_FRAMES + 29);
    expect(up.scale).toBe(0.95);
    expect(stepDynRes(up, 5, BUDGET).scale).toBe(1);
  });

  it('a frame inside the band resets the over-budget run', () => {
    let s = run(createDynRes(), 15, 9);
    s = stepDynRes(s, 12, BUDGET);
    expect(run(s, 15, 9).scale).toBe(1);
  });

  it('never goes below 0.5', () => {
    expect(run(createDynRes(), 40, 1000).scale).toBe(DYN_RES_MIN);
  });

  it('raises one step after 30 consecutive frames below 70 %', () => {
    const low = run(createDynRes(), 40, 10 + 2 * (DYN_RES_SETTLE_FRAMES + 10)); // 0.85
    expect(low.scale).toBe(0.85);
    const settled = run(low, 12, DYN_RES_SETTLE_FRAMES); // inside the band: no run
    expect(run(settled, 5, 29).scale).toBe(0.85);
    expect(run(settled, 5, 30).scale).toBe(0.9);
  });

  it('never goes above 1.0', () => expect(run(createDynRes(), 1, 500).scale).toBe(1));

  it('floating point steps stay exact', () => {
    const s = run(createDynRes(), 40, 1000);
    expect(s.scale).toBe(0.5);
    expect(run(s, 1, (30 + DYN_RES_SETTLE_FRAMES) * 10).scale).toBe(1);
  });

  it('without GPU timestamps the scale stays 1.0', () => {
    expect(run(createDynRes(), null, 500).scale).toBe(1);
  });

  it('losing timestamps resets to 1.0', () => {
    const low = run(createDynRes(), 40, 30);
    expect(low.scale).toBeLessThan(1);
    expect(stepDynRes(low, null, BUDGET).scale).toBe(1);
  });
});

describe('activeRectOf', () => {
  it('scale 1 / undefined is the full target', () => {
    expect(activeRectOf({ width: 1920, height: 1080 })).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
    expect(activeRectOf({ width: 1920, height: 1080 }, 1).width).toBe(1920);
  });
  it('scales from the origin, rounded up, at least 1 px, clamped to the target', () => {
    expect(activeRectOf({ width: 1920, height: 1080 }, 0.5)).toEqual({
      x: 0,
      y: 0,
      width: 960,
      height: 540,
    });
    expect(activeRectOf({ width: 101, height: 51 }, 0.5)).toEqual({
      x: 0,
      y: 0,
      width: 51,
      height: 26,
    });
    expect(activeRectOf({ width: 1920, height: 1080 }, 0.95).width).toBe(1824);
    expect(activeRectOf({ width: 4, height: 4 }, 0.01).width).toBe(1);
    expect(activeRectOf({ width: 4, height: 4 }, 3).width).toBe(4);
  });
});
