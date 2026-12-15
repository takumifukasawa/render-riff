import { describe, expect, it } from 'vitest';
import {
  MAX_CLOCK_DT,
  createTimelineClock,
  restartTimelineClock,
  seekTimelineClock,
  setTimelineClockPlaying,
  stepTimelineClock,
} from './clock';
import { collectPassMarkers } from './events';
import type { TimelineMarker } from './types';

const RES = 1000;
const mk = (tick: number, id = `m${tick}`): TimelineMarker => ({ id, tick, event: 'e' });
const fired = (c: ReturnType<typeof createTimelineClock>, ms: TimelineMarker[]) => {
  const out: TimelineMarker[] = [];
  collectPassMarkers(c, ms, out);
  return out.map((m) => m.id);
};

describe('clock', () => {
  it('first step evaluates tick 0 with dt 0', () => {
    const c = createTimelineClock(RES, 10_000);
    stepTimelineClock(c, 0.016);
    expect(c.tick).toBe(0);
    expect(c.dt).toBe(0);
    stepTimelineClock(c, 0.016);
    expect(c.tick).toBeCloseTo(16);
    expect(c.dt).toBe(0.016);
  });

  it('pause does not advance; resume continues', () => {
    const c = createTimelineClock(RES, 10_000);
    stepTimelineClock(c, 0.01);
    stepTimelineClock(c, 0.01);
    setTimelineClockPlaying(c, false);
    stepTimelineClock(c, 0.01);
    expect(c.tick).toBeCloseTo(10);
    expect(c.dt).toBe(0);
    expect(c.pass).toBe('none');
    setTimelineClockPlaying(c, true);
    stepTimelineClock(c, 0.01);
    expect(c.tick).toBeCloseTo(20);
  });

  it('dt is 0 on a seek frame, then advances', () => {
    const c = createTimelineClock(RES, 10_000);
    stepTimelineClock(c, 0.01);
    seekTimelineClock(c, 5000);
    stepTimelineClock(c, 0.01);
    expect(c.tick).toBe(5000);
    expect(c.dt).toBe(0);
    stepTimelineClock(c, 0.01);
    expect(c.tick).toBeCloseTo(5010);
  });

  it('clamps seek to [0, duration] and dt to 0.1 s', () => {
    const c = createTimelineClock(RES, 10_000);
    seekTimelineClock(c, -5);
    expect(c.tick).toBe(0);
    seekTimelineClock(c, 99_999);
    expect(c.tick).toBe(10_000);
    seekTimelineClock(c, 0);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 5);
    expect(c.dt).toBe(MAX_CLOCK_DT);
    expect(c.tick).toBeCloseTo(100);
    stepTimelineClock(c, -1);
    expect(c.dt).toBe(0);
    stepTimelineClock(c, NaN);
    expect(c.dt).toBe(0);
  });

  it('loop keeps the subtick', () => {
    const c = createTimelineClock(RES, 1000, 'loop');
    seekTimelineClock(c, 950.25);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0.1);
    expect(c.pass).toBe('wrap');
    expect(c.playing).toBe(true);
    expect(c.tick).toBeCloseTo(50.25, 9);
    expect(c.dt).toBe(0.1);
  });

  it('hold ends at duration and stays', () => {
    const c = createTimelineClock(RES, 1000, 'hold');
    seekTimelineClock(c, 950);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0.1);
    expect(c.tick).toBe(1000);
    expect(c.playing).toBe(false);
    expect(c.ended).toBe(true);
    expect(c.stopped).toBe(false);
    expect(c.dt).toBeCloseTo(0.05);
    stepTimelineClock(c, 0.1);
    expect(c.tick).toBe(1000);
    expect(c.dt).toBe(0);
  });

  it('RF1: the frame that reaches the end has the remainder as dt; 0 from the next frame (0028 §6)', () => {
    const c = createTimelineClock(RES, 1000, 'stop');
    seekTimelineClock(c, 980);
    stepTimelineClock(c, 0);
    expect(c.dt).toBe(0); // seek frame
    stepTimelineClock(c, 0.1);
    expect(c.ended).toBe(true);
    expect(c.dt).toBeCloseTo(0.02); // advanced 20 ticks up to the end, not the host 0.1
    stepTimelineClock(c, 0.1);
    expect(c.dt).toBe(0);
  });

  it('stop ends and flags the layer removal; restart resets', () => {
    const c = createTimelineClock(RES, 1000, 'stop');
    seekTimelineClock(c, 999);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0.1);
    expect(c.stopped).toBe(true);
    expect(c.playing).toBe(false);
    restartTimelineClock(c);
    stepTimelineClock(c, 0.1);
    expect(c.tick).toBe(0);
    expect(c.playing).toBe(true);
    expect(c.stopped).toBe(false);
  });
});

describe('event pass', () => {
  // a track's markers are in tick order (validation); same tick in list order
  const ms = [mk(0), mk(100), mk(100, 'm100b'), mk(200), mk(300)];

  it('start frame includes tick 0, in tick order', () => {
    const c = createTimelineClock(RES, 1000);
    stepTimelineClock(c, 0.016);
    expect(fired(c, ms)).toEqual(['m0']);
  });

  it('(prev, T]: excludes prev, includes T, stable order', () => {
    const c = createTimelineClock(RES, 1000);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0.1); // (0, 100]
    expect(fired(c, ms)).toEqual(['m100', 'm100b']);
    stepTimelineClock(c, 0.1); // (100, 200]
    expect(fired(c, ms)).toEqual(['m200']);
    stepTimelineClock(c, 0.1); // (200, 300]
    expect(fired(c, ms)).toEqual(['m300']);
  });

  it('several markers in one frame fire in tick order', () => {
    const c = createTimelineClock(RES, 1000);
    seekTimelineClock(c, 50);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0.1);
    expect(fired(c, ms)).toEqual(['m100', 'm100b']);
    stepTimelineClock(c, 0.1); // (150, 250]
    expect(fired(c, [mk(160), mk(210), mk(260)])).toEqual(['m160', 'm210']);
  });

  it('seek, pause and the frame after a seek-to-marker fire nothing', () => {
    const c = createTimelineClock(RES, 1000);
    stepTimelineClock(c, 0);
    seekTimelineClock(c, 100);
    stepTimelineClock(c, 0.1);
    expect(fired(c, ms)).toEqual([]);
    setTimelineClockPlaying(c, false);
    stepTimelineClock(c, 0.1);
    expect(fired(c, ms)).toEqual([]);
    seekTimelineClock(c, 0);
    setTimelineClockPlaying(c, true);
    stepTimelineClock(c, 0.1);
    expect(fired(c, ms)).toEqual([]); // seek to 0 is not a start
  });

  it('loop wrap: (prev, end) then [0, T], in pass order', () => {
    const c = createTimelineClock(RES, 1000, 'loop');
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0.1);
    seekTimelineClock(c, 900);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0.05); // armed [900, 950]
    stepTimelineClock(c, 0.1); // 950 -> 1050 wraps to 50
    const m = [mk(0), mk(50), mk(51), mk(900), mk(960), mk(1000)];
    // 1000 == tick 0 of the next loop: not fired at the end edge, fired as tick 0 only;
    // the markers before the end come first (0037 §3.7 "in tick order from prev")
    expect(fired(c, m)).toEqual(['m960', 'm0', 'm50']);
  });

  it('hold end frame fires markers up to and including duration', () => {
    const c = createTimelineClock(RES, 1000);
    seekTimelineClock(c, 950);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0.1); // armed [950, 1000]
    expect(fired(c, [mk(960), mk(1000), mk(1001)])).toEqual(['m960', 'm1000']);
    stepTimelineClock(c, 0.1);
    expect(fired(c, [mk(1000)])).toEqual([]);
  });

  it('restart fires the start frame again', () => {
    const c = createTimelineClock(RES, 1000);
    stepTimelineClock(c, 0);
    stepTimelineClock(c, 0.1);
    restartTimelineClock(c);
    stepTimelineClock(c, 0.1);
    expect(fired(c, ms)).toEqual(['m0']);
  });
});
