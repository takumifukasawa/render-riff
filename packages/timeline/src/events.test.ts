import { describe, expect, it } from 'vitest';
import {
  createTimelineClock,
  restartTimelineClock,
  seekTimelineClock,
  setTimelineClockPlaying,
  stepTimelineClock,
  type TimelineClock,
} from './clock';
import {
  collectPassMarkers,
  markerFiresInPass,
  markerPassRange,
  passOrderKey,
  sortPassMarkers,
} from './events';
import type { TimelineMarker } from './types';

/** Decision 0037 §6.2 / §3.7: arming after a seek, several wraps in one step, binary search. */

const RES = 1000;
const NO_CLAMP = { clamp: false } as const;
const mk = (tick: number, id = `m${tick}`): TimelineMarker => ({ id, tick, event: 'e' });
const fired = (c: TimelineClock, ms: readonly TimelineMarker[]): string[] => {
  const out: TimelineMarker[] = [];
  collectPassMarkers(c, ms, out);
  return out.map((m) => m.id);
};
/** A playing clock past its start frame at `tick`. */
function playingAt(tick: number, duration = 1000, wrap: 'loop' | 'hold' | 'stop' = 'hold') {
  const c = createTimelineClock(RES, duration, wrap);
  stepTimelineClock(c, 0); // start frame
  if (tick > 0) stepTimelineClock(c, tick / RES, NO_CLAMP);
  expect(c.tick).toBeCloseTo(tick);
  return c;
}

describe('arming (0037 §6.2, U2: a cue jumped to then played fires once)', () => {
  const ms = [mk(0), mk(100), mk(200), mk(300)];

  it('seek while playing: the seek frame fires nothing, the next step fires [S, T]', () => {
    const c = playingAt(50);
    seekTimelineClock(c, 100);
    stepTimelineClock(c, 0.016);
    expect(fired(c, ms)).toEqual([]);
    expect(c.armed).toBe(true);
    stepTimelineClock(c, 0.05);
    expect(c.passInclusive).toBe(true);
    expect(fired(c, ms)).toEqual(['m100']);
    expect(c.armed).toBe(false);
    stepTimelineClock(c, 0.05); // (150, 200]
    expect(fired(c, ms)).toEqual(['m200']);
  });

  it('seek while paused, then play: S fires once; pausing after S does not repeat it', () => {
    const c = playingAt(10);
    setTimelineClockPlaying(c, false);
    seekTimelineClock(c, 200);
    stepTimelineClock(c, 0.016);
    stepTimelineClock(c, 0.016);
    stepTimelineClock(c, 0.016);
    expect(fired(c, ms)).toEqual([]);
    setTimelineClockPlaying(c, true);
    stepTimelineClock(c, 0.01); // [200, 210]
    expect(fired(c, ms)).toEqual(['m200']);
    setTimelineClockPlaying(c, false);
    stepTimelineClock(c, 0.01);
    setTimelineClockPlaying(c, true);
    stepTimelineClock(c, 0.01); // (210, 220]
    expect(fired(c, ms)).toEqual([]);
  });

  it('a zero-dt playing step (audio hold) keeps the arming for the first real step', () => {
    const c = playingAt(10);
    seekTimelineClock(c, 100);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0);
    expect(c.pass).toBe('none');
    expect(fired(c, ms)).toEqual([]);
    stepTimelineClock(c, 0.001);
    expect(fired(c, ms)).toEqual(['m100']);
  });

  it('30 seeks interleaved with playing frames fire nothing', () => {
    const c = playingAt(0);
    for (let i = 0; i < 30; i++) {
      seekTimelineClock(c, (i * 37) % 300);
      stepTimelineClock(c, 0.016);
      expect(fired(c, ms)).toEqual([]);
    }
  });

  it('a later seek moves the arming; restart is a start frame, not an armed step', () => {
    const c = playingAt(10);
    seekTimelineClock(c, 100);
    stepTimelineClock(c, 0.016);
    seekTimelineClock(c, 200);
    stepTimelineClock(c, 0.016);
    stepTimelineClock(c, 0.05);
    expect(fired(c, ms)).toEqual(['m200']);
    restartTimelineClock(c);
    stepTimelineClock(c, 0.016);
    expect(c.pass).toBe('start');
    expect(fired(c, ms)).toEqual(['m0']);
    stepTimelineClock(c, 0.1); // (0, 100]
    expect(fired(c, ms)).toEqual(['m100']);
  });

  it('a clock created paused (playOnAwake false) fires its start tick when played', () => {
    const c = createTimelineClock(RES, 1000, 'hold', false);
    stepTimelineClock(c, 0.016);
    expect(fired(c, ms)).toEqual([]);
    setTimelineClockPlaying(c, true);
    stepTimelineClock(c, 0.05);
    expect(fired(c, ms)).toEqual(['m0']);
  });
});

describe('several wraps in one step (0037 §3.7) and stepTimelineClock clamp', () => {
  const ms = [mk(0), mk(100), mk(500), mk(900), mk(1000), mk(1200)];

  it('the default clamp keeps 0.1 s; clamp false steps the real dt', () => {
    const a = playingAt(0, 10_000);
    stepTimelineClock(a, 0.5);
    expect(a.tick).toBeCloseTo(100);
    expect(a.dt).toBe(0.1);
    const b = playingAt(0, 10_000);
    stepTimelineClock(b, 0.5, NO_CLAMP);
    expect(b.tick).toBeCloseTo(500);
    expect(b.dt).toBe(0.5);
    stepTimelineClock(b, Number.NaN, NO_CLAMP);
    stepTimelineClock(b, -1, NO_CLAMP);
    expect(b.tick).toBeCloseTo(500);
  });

  it('crossing the end twice fires each marker once, in tick order from prev', () => {
    const c = playingAt(600, 1000, 'loop');
    stepTimelineClock(c, 2.1, NO_CLAMP); // 600 -> 2700 = two wraps, T = 700
    expect(c.pass).toBe('wrap');
    expect(c.wraps).toBe(2);
    expect(c.tick).toBeCloseTo(700);
    expect(fired(c, ms)).toEqual(['m900', 'm0', 'm100', 'm500']);
  });

  it('one wrap whose T passes prev also fires each marker once', () => {
    const c = playingAt(100, 1000, 'loop');
    stepTimelineClock(c, 1.2, NO_CLAMP); // 100 -> 1300 -> T = 300 (> prev)
    expect(c.wraps).toBe(1);
    expect(fired(c, ms)).toEqual(['m500', 'm900', 'm0', 'm100']);
  });

  it('armed and several wraps: [S, end) then [0, S)', () => {
    const c = playingAt(10, 1000, 'loop');
    seekTimelineClock(c, 500);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 3, NO_CLAMP);
    expect(fired(c, ms)).toEqual(['m500', 'm900', 'm0', 'm100']);
  });

  it('hold / stop: a big step ends at duration and fires through it', () => {
    const c = playingAt(600, 1000, 'hold');
    stepTimelineClock(c, 5, NO_CLAMP);
    expect(c.tick).toBe(1000);
    expect(c.ended).toBe(true);
    expect(c.dt).toBeCloseTo(0.4);
    expect(fired(c, ms)).toEqual(['m900', 'm1000']);
  });

  it('a marker at duration fires under hold / stop, never under loop; after it never', () => {
    for (const wrap of ['hold', 'stop'] as const) {
      const c = playingAt(950, 1000, wrap);
      stepTimelineClock(c, 0.1);
      expect(fired(c, ms), wrap).toEqual(['m1000']);
    }
    const l = playingAt(950, 1000, 'loop');
    for (let i = 0; i < 30; i++) {
      stepTimelineClock(l, 0.1);
      expect(fired(l, [mk(1000), mk(1200)])).toEqual([]);
    }
  });
});

describe('binary search pass equals the linear pass', () => {
  /** Seeded PRNG (mulberry32). */
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const linear = (c: TimelineClock, ms: readonly TimelineMarker[]): string[] =>
    ms
      .map((m, i) => ({ m, i }))
      .filter(({ m }) => markerFiresInPass(c, m.tick))
      .sort((a, b) => passOrderKey(c, a.m.tick) - passOrderKey(c, b.m.tick) || a.i - b.i)
      .map(({ m }) => m.id);

  it('5000 random steps, seeks, pauses and wraps', () => {
    const r = rng(7);
    for (const wrap of ['loop', 'hold', 'stop'] as const) {
      const duration = 2000;
      const ms: TimelineMarker[] = [];
      let t = 0;
      for (let i = 0; i < 300; i++) {
        t += Math.floor(r() * 12); // duplicates on purpose
        ms.push(mk(t, `k${i}`));
      }
      const c = createTimelineClock(RES, duration, wrap);
      let firedCount = 0;
      for (let step = 0; step < 5000; step++) {
        const x = r();
        if (x < 0.05) seekTimelineClock(c, Math.floor(r() * duration));
        else if (x < 0.08) setTimelineClockPlaying(c, !c.playing);
        else if (x < 0.1) restartTimelineClock(c);
        stepTimelineClock(c, r() < 0.05 ? r() * 6 : r() * 0.05, NO_CLAMP);
        const got = fired(c, ms);
        expect(got).toEqual(linear(c, ms));
        firedCount += got.length;
      }
      expect(firedCount).toBeGreaterThan(100);
    }
  });

  it('markerPassRange gives the index ranges', () => {
    const c = playingAt(600, 1000, 'loop');
    stepTimelineClock(c, 0.5); // clamped: 600 -> 700
    const r = [0, 0, 0, 0];
    const ms = [mk(0), mk(100), mk(650), mk(700), mk(701)];
    expect(markerPassRange(c, ms, r)).toBe(1);
    expect(r.slice(0, 2)).toEqual([2, 4]);
  });
});

// Node globals for the bench (the package compiles without node types).
declare const process: { stdout: { write(s: string): void } };
declare const performance: { now(): number };

describe('marker pass bench (0037 §9)', () => {
  it('10 000 markers on 50 tracks: <= 0.05 ms per frame', () => {
    const RES24 = 24_000;
    const duration = RES24 * 60;
    const tracks: TimelineMarker[][] = [];
    for (let t = 0; t < 50; t++) {
      const ms: TimelineMarker[] = [];
      for (let i = 0; i < 200; i++)
        ms.push(mk(Math.floor((i * duration) / 200) + t * 37, `t${t}m${i}`));
      tracks.push(ms);
    }
    const c = createTimelineClock(RES24, duration, 'loop');
    const out: TimelineMarker[] = [];
    let total = 0;
    const frame = (): void => {
      stepTimelineClock(c, 1 / 60);
      out.length = 0;
      for (let t = 0; t < 50; t++) collectPassMarkers(c, tracks[t]!, out);
      sortPassMarkers(c, out);
      total += out.length;
    };
    for (let i = 0; i < 20_000; i++) frame(); // warm up (JIT), several loops
    let ms = Infinity;
    for (let run = 0; run < 9; run++) {
      const t0 = performance.now();
      for (let i = 0; i < 2000; i++) frame();
      ms = Math.min(ms, (performance.now() - t0) / 2000);
    }
    process.stdout.write(`CA1 marker pass bench: ${(ms * 1000).toFixed(2)} us/frame\n`);
    expect(total).toBeGreaterThan(0);
    expect(ms).toBeLessThan(0.05);
  });
});
