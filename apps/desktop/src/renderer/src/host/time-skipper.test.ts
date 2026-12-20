import { describe, expect, it } from 'vitest';
import {
  createTimeSkipper,
  execTimeSkipper,
  resetTimeSkipper,
  restartTimeSkipper,
  setTimeSkipperDivisor,
  timeSkipperTargetMs,
  type TimeSkipper,
} from './time-skipper';

/** A tick as {render, time, dt, first} (skipped ticks: render false). */
function tick(s: TimeSkipper, t: number) {
  const r = execTimeSkipper(s, t);
  return r ? { render: true, ...r } : { render: false, time: NaN, dt: 0, first: false };
}

const HZ120 = 1000 / 120;

function run(s: TimeSkipper, deltas: number[], start = 1000) {
  let t = start;
  const out = [tick(s, t)];
  for (const d of deltas) {
    t += d;
    out.push(tick(s, t));
  }
  return out;
}

describe('TimeSkipper', () => {
  it('divisor 1 renders every tick; time is real elapsed, dt the real delta', () => {
    const s = createTimeSkipper();
    const r = run(s, [HZ120, HZ120, 30]);
    expect(r.map((d) => d.render)).toEqual([true, true, true, true]);
    expect(r[0]).toMatchObject({ first: true, time: 0, dt: 0 });
    expect(r[1]!.first).toBe(false);
    expect(r[2]!.time).toBeCloseTo((2 * HZ120) / 1000, 9);
    expect(r[3]!.dt).toBeCloseTo(0.03, 9);
  });

  it('divisor 2 at 120 Hz renders every other tick (60 Hz), dt spans both intervals', () => {
    const s = createTimeSkipper({ divisor: 2 });
    const r = run(s, Array(8).fill(HZ120));
    expect(r.map((d) => d.render)).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
      true,
    ]);
    expect(r[2]!.dt).toBeCloseTo((2 * HZ120) / 1000, 9);
    expect(s.rendered).toBe(5);
    expect(s.skipped).toBe(4);
  });

  it('is time based: tolerates jitter and renders at once after a dropped display frame', () => {
    const s = createTimeSkipper({ divisor: 2 });
    // jittered 120 Hz: every other tick still renders
    const jitter = [8.0, 8.7, 8.1, 8.6, 8.2, 8.5];
    expect(run(s, jitter).map((d) => d.render)).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      true,
    ]);
    // one display frame dropped (16.7 ms gap): that tick renders, the cadence restarts from it
    const s2 = createTimeSkipper({ divisor: 2 });
    expect(run(s2, [HZ120, HZ120, 2 * HZ120, HZ120, HZ120]).map((d) => d.render)).toEqual([
      true,
      false,
      true,
      true,
      false,
      true,
    ]);
  });

  it('learns the display interval (60 Hz display, divisor 2 = 30 Hz)', () => {
    const s = createTimeSkipper({ divisor: 2 });
    const r = run(s, Array(120).fill(1000 / 60));
    expect(s.intervalMs).toBeCloseTo(1000 / 60, 1);
    // once learned, every other tick
    expect(r.slice(-6).filter((d) => d.render).length).toBe(3);
  });

  it('stalls do not move the interval estimate; setDivisor / reset', () => {
    const s = createTimeSkipper();
    run(s, [HZ120, 500, HZ120]);
    expect(s.intervalMs).toBeCloseTo(HZ120, 6);
    setTimeSkipperDivisor(s, 3);
    expect(timeSkipperTargetMs(s)).toBeCloseTo(3 * HZ120, 6);
    expect(() => setTimeSkipperDivisor(s, 1.5)).toThrow();
    expect(() => createTimeSkipper({ divisor: 0 })).toThrow();
    resetTimeSkipper(s);
    expect(tick(s, 5000)).toMatchObject({ first: true, render: true, time: 0, dt: 0 });
  });
});

describe('TimeSkipper restart (C403)', () => {
  it('the next tick is time 0 but not a first tick: dt and the cadence continue', () => {
    const s = createTimeSkipper();
    tick(s, 1000);
    tick(s, 1000 + HZ120);
    expect(tick(s, 1000 + 2 * HZ120).time).toBeCloseTo((2 * HZ120) / 1000, 9);
    restartTimeSkipper(s);
    const r = tick(s, 1000 + 3 * HZ120);
    expect(r).toMatchObject({ render: true, time: 0, first: false });
    expect(r.dt).toBeCloseTo(HZ120 / 1000, 9);
    expect(tick(s, 1000 + 4 * HZ120).time).toBeCloseTo(HZ120 / 1000, 9);
  });
});
