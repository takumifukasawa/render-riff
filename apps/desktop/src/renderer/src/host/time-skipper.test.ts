import { describe, expect, it } from 'vitest';
import { TimeSkipper } from './time-skipper';

const HZ120 = 1000 / 120;

function run(s: TimeSkipper, deltas: number[], start = 1000) {
  let t = start;
  const out = [s.tick(t)];
  for (const d of deltas) {
    t += d;
    out.push(s.tick(t));
  }
  return out;
}

describe('TimeSkipper', () => {
  it('divisor 1 renders every tick; time is real elapsed, dt the real delta', () => {
    const s = new TimeSkipper();
    const r = run(s, [HZ120, HZ120, 30]);
    expect(r.map((d) => d.render)).toEqual([true, true, true, true]);
    expect(r[0]).toMatchObject({ first: true, time: 0, dt: 0 });
    expect(r[1]!.first).toBe(false);
    expect(r[2]!.time).toBeCloseTo((2 * HZ120) / 1000, 9);
    expect(r[3]!.dt).toBeCloseTo(0.03, 9);
  });

  it('divisor 2 at 120 Hz renders every other tick (60 Hz), dt spans both intervals', () => {
    const s = new TimeSkipper({ divisor: 2 });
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
    const s = new TimeSkipper({ divisor: 2 });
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
    const s2 = new TimeSkipper({ divisor: 2 });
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
    const s = new TimeSkipper({ divisor: 2 });
    const r = run(s, Array(120).fill(1000 / 60));
    expect(s.displayIntervalMs()).toBeCloseTo(1000 / 60, 1);
    // once learned, every other tick
    expect(r.slice(-6).filter((d) => d.render).length).toBe(3);
  });

  it('stalls do not move the interval estimate; setDivisor / reset', () => {
    const s = new TimeSkipper();
    run(s, [HZ120, 500, HZ120]);
    expect(s.displayIntervalMs()).toBeCloseTo(HZ120, 6);
    s.setDivisor(3);
    expect(s.targetIntervalMs()).toBeCloseTo(3 * HZ120, 6);
    expect(() => s.setDivisor(1.5)).toThrow();
    expect(() => new TimeSkipper({ divisor: 0 })).toThrow();
    s.reset();
    expect(s.tick(5000)).toMatchObject({ first: true, render: true, time: 0, dt: 0 });
  });
});
