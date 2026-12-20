import { describe, expect, it } from 'vitest';
import type { TimelineDirectorState, TimelineStateEvent } from '../host/protocol';
import { playheadSeconds, playheadTick, timelineDirectorView } from './state';

const dir = (o: Partial<TimelineDirectorState> = {}): TimelineDirectorState => ({
  entity: 'e',
  component: 'c',
  timeline: 'intro',
  tick: 1000,
  playing: true,
  wrap: 'hold',
  duration: 10_000,
  tickResolution: 1000,
  ...o,
});
const event = (directors: TimelineDirectorState[], at = 5000): TimelineStateEvent => ({
  previewing: true,
  playing: true,
  seq: 1,
  at,
  directors,
});

describe('TB4: timelineDirectorView', () => {
  it('finds one director by entity / component; null without an event or a match', () => {
    const e = event([dir(), dir({ entity: 'f', timeline: 'outro' })]);
    expect(timelineDirectorView(e, 'f', 'c')?.director.timeline).toBe('outro');
    expect(timelineDirectorView(e, 'f', 'c')).toMatchObject({ previewing: true, at: 5000 });
    expect(timelineDirectorView(e, 'x', 'c')).toBeNull();
    expect(timelineDirectorView(null, 'e', 'c')).toBeNull();
  });
});

describe('CA4: evalAt (0037 §3.14)', () => {
  it("interpolates from the director's evaluation; during the audio hold it waits until then", () => {
    const v = timelineDirectorView(event([dir({ evalAt: 5100 })], 5300), 'e', 'c')!;
    expect(v.at).toBe(5100);
    expect(playheadTick(v, 5600)).toBe(1500);
    // hold: evalAt = the evaluation + the hold left; the playhead stays at the start tick
    const held = timelineDirectorView(event([dir({ tick: 0, evalAt: 5040 })], 5000), 'e', 'c')!;
    expect(playheadTick(held, 5020)).toBe(0);
    expect(playheadTick(held, 5140)).toBe(100);
  });
});

describe('TB4: playhead interpolation', () => {
  const view = (o: Partial<TimelineDirectorState>, at = 5000) =>
    timelineDirectorView(event([dir(o)], at), 'e', 'c')!;

  it('advances from the event while playing (seconds follow the tick resolution)', () => {
    expect(playheadTick(view({}), 5000)).toBe(1000);
    expect(playheadTick(view({}), 5500)).toBe(1500);
    expect(playheadSeconds(view({}), 5500)).toBe(1.5);
    expect(playheadTick(view({ tickResolution: 24000, tick: 0, duration: 1e9 }), 5250)).toBe(6000);
  });

  it('stays put while paused, and does not go back when now is before at', () => {
    expect(playheadTick(view({ playing: false }), 9000)).toBe(1000);
    expect(playheadTick(view({}), 4000)).toBe(1000);
  });

  it('loop wraps, hold / stop stop at the end', () => {
    expect(playheadTick(view({ wrap: 'loop', tick: 9500 }), 6000)).toBe(500);
    expect(playheadTick(view({ wrap: 'hold', tick: 9500 }), 6000)).toBe(10_000);
    expect(playheadTick(view({ wrap: 'stop', tick: 9500 }), 6000)).toBe(10_000);
  });

  it('an unknown timeline (duration / resolution 0) is not extrapolated or wrapped', () => {
    expect(playheadTick(view({ tickResolution: 0, duration: 0 }), 9000)).toBe(1000);
    expect(playheadSeconds(view({ tickResolution: 0, duration: 0 }), 9000)).toBe(0);
    expect(playheadTick(view({ duration: 0 }), 6000)).toBe(2000);
  });

  it('a new event corrects the local advance', () => {
    const first = view({}, 5000);
    expect(playheadTick(first, 5400)).toBe(1400);
    const corrected = view({ tick: 1300 }, 5400);
    expect(playheadTick(corrected, 5400)).toBe(1300);
    expect(playheadTick(corrected, 5600)).toBe(1500);
  });
});
