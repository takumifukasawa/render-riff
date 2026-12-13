import { describe, expect, it } from 'vitest';
import { timelineFieldsOf, timelineFieldsOfClock } from './shader-clock';

describe('timelineFieldsOf', () => {
  it('keeps both fields when present and finite, else {}', () => {
    expect(timelineFieldsOf(undefined)).toEqual({});
    expect(timelineFieldsOf(null)).toEqual({});
    expect(timelineFieldsOf({})).toEqual({});
    expect(timelineFieldsOf({ timelineTime: 1 })).toEqual({});
    expect(timelineFieldsOf({ timelineTime: Number.NaN, timelineDt: 0.1 })).toEqual({});
    expect(timelineFieldsOf({ timelineTime: 2, timelineDt: 0.5, extra: 1 } as never)).toEqual({
      timelineTime: 2,
      timelineDt: 0.5,
    });
  });
});

describe('timelineFieldsOfClock', () => {
  it('maps a clock to the frame fields', () => {
    expect(timelineFieldsOfClock(null)).toEqual({});
    expect(timelineFieldsOfClock({ time: 3, dt: 0.25 })).toEqual({
      timelineTime: 3,
      timelineDt: 0.25,
    });
  });
});
