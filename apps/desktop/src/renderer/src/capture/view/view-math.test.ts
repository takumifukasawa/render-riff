import { describe, expect, it } from 'vitest';
import {
  clampRange,
  depthToRgb,
  INVALID_DEPTH_RGB,
  legendStops,
  normalizeDepth,
  turbo,
} from './colormap';
import { confidenceRgb, confidenceToRgba, CONFIDENCE_UNKNOWN, maskToRgba } from './confidence';
import {
  computeLatencyMs,
  createRateMeter,
  tickRateMeter,
  rateRateMeter,
  createEma,
  addEma,
} from './latency';
import {
  createLatestScheduler,
  pushLatestScheduler,
  stopLatestScheduler,
} from './latest-scheduler';
import { cameraAxes, projectAxis, translationOf } from './pose';

describe('colormap', () => {
  it('normalizes and clamps', () => {
    expect(normalizeDepth(1, 1, 3)).toBe(0);
    expect(normalizeDepth(2, 1, 3)).toBe(0.5);
    expect(normalizeDepth(9, 1, 3)).toBe(1);
    expect(normalizeDepth(0.1, 1, 3)).toBe(0);
    expect(normalizeDepth(2, 3, 3)).toBe(0);
  });
  it('invalid depth gets the distinct colour', () => {
    for (const d of [0, NaN, -1, Infinity])
      expect(depthToRgb(d, 0.3, 5)).toEqual([...INVALID_DEPTH_RGB]);
    expect(depthToRgb(1, 0.3, 5)).not.toEqual([...INVALID_DEPTH_RGB]);
  });
  it('turbo ends differ and stay in 0..1', () => {
    expect(turbo(0)).not.toEqual(turbo(1));
    for (const t of [-1, 0, 0.3, 0.7, 1, 2])
      for (const c of turbo(t)) expect(c >= 0 && c <= 1).toBe(true);
  });
  it('legend spans near..far', () => {
    const s = legendStops(0.5, 4.5, 5);
    expect(s.map((x) => x.depth)).toEqual([0.5, 1.5, 2.5, 3.5, 4.5]);
    expect(s[0]!.rgb).toEqual(turbo(0));
    expect(s[4]!.rgb).toEqual(turbo(1));
  });
  it('clampRange keeps near < far', () => {
    expect(clampRange(2, 1)).toEqual([2, 2.05]);
    expect(clampRange(-1, 3)).toEqual([0, 3]);
  });
});

describe('confidence / mask palette', () => {
  it('maps 0/1/2 to three distinct colours, others neutral', () => {
    const c = [0, 1, 2].map((l) => confidenceRgb(l).join());
    expect(new Set(c).size).toBe(3);
    expect(confidenceRgb(7)).toEqual(CONFIDENCE_UNKNOWN);
    const rgba = confidenceToRgba(new Uint8Array([0, 1, 2, 9]), 2, 2);
    expect([...rgba.slice(0, 4)]).toEqual([...confidenceRgb(0), 255]);
    expect([...rgba.slice(12, 16)]).toEqual([...CONFIDENCE_UNKNOWN, 255]);
  });
  it('mask overlay alpha scales with person value', () => {
    const o = maskToRgba(new Uint8Array([0, 255]), 2, 1, 0.5);
    expect(o[3]).toBe(0);
    expect(o[7]).toBe(128);
    const g = maskToRgba(new Uint8Array([0, 255]), 2, 1, 1, true);
    expect([g[0], g[4], g[3]]).toEqual([0, 255, 255]);
  });
});

describe('latency', () => {
  it('maps device sentAt to Mac clock with the offset', () => {
    // device clock is 1000 ms ahead of the Mac: sent at device 11_000 = Mac 10_000; received 10_040.
    expect(computeLatencyMs(10_040, 11_000, 1000)).toBe(40);
    expect(computeLatencyMs(10_040, 9_000, -1000)).toBe(40);
  });
  it('null without offset or with garbage', () => {
    expect(computeLatencyMs(1, 1, null)).toBeNull();
    expect(computeLatencyMs(NaN, 1, 0)).toBeNull();
  });
  it('rate meter and ema', () => {
    const r = createRateMeter(1000);
    for (let i = 0; i < 30; i++) tickRateMeter(r, i * 33);
    expect(rateRateMeter(r, 990)).toBe(30);
    expect(rateRateMeter(r, 5000)).toBe(0);
    const e = createEma(0.5);
    expect(addEma(e, 10)).toBe(10);
    expect(addEma(e, 20)).toBe(15);
  });
});

describe('pose', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1];
  it('reads translation and axes', () => {
    expect(translationOf(identity)).toEqual([1, 2, 3]);
    const a = cameraAxes(identity);
    expect(a.right).toEqual([1, 0, 0]);
    expect(a.up).toEqual([0, 1, 0]);
    expect(a.forward).toEqual([-0, -0, -1]);
  });
  it('projects +X right and +Y up', () => {
    expect(projectAxis([1, 0, 0], 10)).toEqual([10, -0]);
    expect(projectAxis([0, 1, 0], 10)).toEqual([0, -10]);
  });
});

describe('LatestScheduler', () => {
  function harness() {
    const queue: (() => void)[] = [];
    const seen: number[] = [];
    let release: (() => void) | null = null;
    const s = createLatestScheduler<number>({
      process: (n) => {
        seen.push(n);
        if (n === 100) return new Promise<void>((r) => (release = r));
      },
      requestFrame: (cb) => queue.push(cb),
      cancelFrame: () => {},
    });
    const flush = async () => {
      const q = queue.splice(0);
      for (const f of q) f();
      await Promise.resolve();
      await Promise.resolve();
    };
    return { s, seen, flush, queue, release: () => release?.() };
  }
  it('renders only the newest frame and counts skipped', async () => {
    const h = harness();
    for (let i = 1; i <= 5; i++) pushLatestScheduler(h.s, i);
    await h.flush();
    expect(h.seen).toEqual([5]);
    expect(h.s.skipped).toBe(4);
  });
  it('no backlog while a slow frame is processing', async () => {
    const h = harness();
    pushLatestScheduler(h.s, 100);
    await h.flush();
    pushLatestScheduler(h.s, 1);
    pushLatestScheduler(h.s, 2);
    pushLatestScheduler(h.s, 3);
    expect(h.queue.length).toBe(0); // busy: nothing scheduled
    h.release();
    await h.flush();
    await h.flush();
    expect(h.seen).toEqual([100, 3]);
    expect(h.s.skipped).toBe(2);
  });
  it('stop drops pending and ignores pushes', async () => {
    const h = harness();
    pushLatestScheduler(h.s, 1);
    stopLatestScheduler(h.s);
    pushLatestScheduler(h.s, 2);
    await h.flush();
    expect(h.seen).toEqual([]);
  });
});
