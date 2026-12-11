import { describe, expect, it } from 'vitest';
import { resolveTimelineUniforms, timelineClockOf } from './timeline-clock';

describe('timelineClockOf', () => {
  it('needs both fields, finite', () => {
    expect(timelineClockOf(undefined)).toBeNull();
    expect(timelineClockOf(null)).toBeNull();
    expect(timelineClockOf({})).toBeNull();
    expect(timelineClockOf({ timelineTime: 1 })).toBeNull();
    expect(timelineClockOf({ timelineTime: Number.NaN, timelineDt: 0.1 })).toBeNull();
    expect(timelineClockOf({ timelineTime: 2, timelineDt: 0.5, extra: 1 } as never)).toEqual({
      time: 2,
      dt: 0.5,
    });
  });
});

describe('resolveTimelineUniforms', () => {
  const own = { time: 10, dt: 0.016 };
  it('falls back to the kind own time / dt without a timeline', () => {
    expect(resolveTimelineUniforms(own, null)).toEqual({
      timelineTime: 10,
      timelineDeltaTime: 0.016,
    });
    expect(resolveTimelineUniforms(own, undefined, { index: 0, count: 3 })).toEqual({
      timelineTime: 10,
      timelineDeltaTime: 0.016,
    });
  });
  it('uses the timeline clock when set', () => {
    expect(resolveTimelineUniforms(own, { time: 3, dt: 0.5 })).toEqual({
      timelineTime: 3,
      timelineDeltaTime: 0.5,
    });
    // a timeline at 0 (start of the main director) is a value, not "absent"
    expect(resolveTimelineUniforms(own, { time: 0, dt: 0 })).toEqual({
      timelineTime: 0,
      timelineDeltaTime: 0,
    });
  });
  it('one step equals the frame clock', () => {
    expect(resolveTimelineUniforms(own, { time: 3, dt: 0.5 }, { index: 0, count: 1 })).toEqual({
      timelineTime: 3,
      timelineDeltaTime: 0.5,
    });
  });
  it('splits the frame dt over the steps; the last step is the frame time', () => {
    const t = { time: 3, dt: 0.5 };
    const a = resolveTimelineUniforms(own, t, { index: 0, count: 2 });
    const b = resolveTimelineUniforms(own, t, { index: 1, count: 2 });
    expect(a).toEqual({ timelineTime: 2.75, timelineDeltaTime: 0.25 });
    expect(b).toEqual({ timelineTime: 3, timelineDeltaTime: 0.25 });
  });
});
