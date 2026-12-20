import { describe, expect, it } from 'vitest';
import {
  formatFrames,
  formatTime,
  formatTimecode,
  fromUnits,
  handTurns,
  nearestIndex,
  parseTime,
  retime,
  shiftUnit,
  timecodeSegments,
  toUnits,
  unitFrames,
  unitRange,
} from './time-next-model';

describe('time units (UL2d)', () => {
  it('splits frames into hours, minutes, seconds and frames and back', () => {
    // 855 frames at 24 fps = 35 s 15 f
    expect(toUnits(855, 24)).toEqual({ hour: 0, minute: 0, second: 35, frame: 15 });
    const f = 1 * 3600 * 30 + 2 * 60 * 30 + 3 * 30 + 4;
    expect(toUnits(f, 30)).toEqual({ hour: 1, minute: 2, second: 3, frame: 4 });
    expect(fromUnits({ hour: 1, minute: 2, second: 3, frame: 4 }, 30)).toBe(f);
    expect(toUnits(-5, 24)).toEqual({ hour: 0, minute: 0, second: 0, frame: 0 });
  });

  it('knows each unit’s length and range', () => {
    expect(unitFrames('hour', 24)).toBe(86400);
    expect(unitFrames('minute', 60)).toBe(3600);
    expect(unitFrames('second', 30)).toBe(30);
    expect(unitFrames('frame', 30)).toBe(1);
    expect(unitRange('frame', 60)).toBe(60);
    expect(unitRange('minute', 24)).toBe(60);
    expect(unitRange('hour', 24)).toBe(Infinity);
  });

  it('formats as SMPTE timecode or frames', () => {
    expect(formatTimecode(855, 24)).toBe('00:00:35:15');
    expect(timecodeSegments(855, 24)).toEqual(['00', '00', '35', '15']);
    expect(formatFrames(855)).toBe('855F');
    expect(formatTime(855, 24, 'frames')).toBe('855F');
    expect(formatTime(855, 24, 'smpte')).toBe('00:00:35:15');
  });

  it('parses timecodes from the right, frames and seconds', () => {
    expect(parseTime('00:00:35:15', 24)).toBe(855);
    expect(parseTime('35:15', 24)).toBe(855);
    expect(parseTime('1:00:00', 24)).toBe(60 * 24);
    expect(parseTime('855', 24)).toBe(855);
    expect(parseTime('855F', 24)).toBe(855);
    expect(parseTime('1.5s', 30)).toBe(45);
    // a frame count past the rate carries
    expect(parseTime('01:30', 24)).toBe(54);
    expect(parseTime('', 24)).toBeNull();
    expect(parseTime('1:2:3:4:5', 24)).toBeNull();
    expect(parseTime('abc', 24)).toBeNull();
  });
});

describe('dragging one unit (UL2d)', () => {
  it('carries into the larger units', () => {
    // 00:00:59:00 + 1 s = 00:01:00:00
    const f = parseTime('59:00', 24)!;
    expect(formatTimecode(shiftUnit(f, 24, 'second', 1, true), 24)).toBe('00:01:00:00');
    expect(formatTimecode(shiftUnit(855, 24, 'frame', 10, true), 24)).toBe('00:00:36:01');
    expect(shiftUnit(10, 24, 'second', -1, true)).toBe(0);
  });

  it('without carry (Q) only the unit’s digits change and wrap', () => {
    const f = parseTime('00:01:59:23', 24)!;
    expect(formatTimecode(shiftUnit(f, 24, 'second', 1, false), 24)).toBe('00:01:00:23');
    expect(formatTimecode(shiftUnit(f, 24, 'frame', 2, false), 24)).toBe('00:01:59:01');
    expect(formatTimecode(shiftUnit(f, 24, 'minute', -2, false), 24)).toBe('00:59:59:23');
    expect(formatTimecode(shiftUnit(f, 24, 'hour', -1, false), 24)).toBe('00:01:59:23');
  });

  it('keeps the time when the frame rate changes', () => {
    expect(retime({ frames: 48, fps: 24 }, 60)).toEqual({ frames: 120, fps: 60 });
    expect(retime({ frames: 855, fps: 24 }, 30)).toEqual({ frames: 1069, fps: 30 });
  });

  it('picks the nearest segment for a press between the digits', () => {
    expect(nearestIndex(12, [10, 30, 50, 70])).toBe(0);
    expect(nearestIndex(41, [10, 30, 50, 70])).toBe(2);
    expect(nearestIndex(200, [10, 30, 50, 70])).toBe(3);
    expect(nearestIndex(0, [])).toBe(-1);
  });

  it('puts the clock hands like a clock (turns from 12 o’clock)', () => {
    expect(handTurns(12, 24, 'frame')).toBe(0.5);
    expect(handTurns(15 * 24, 24, 'second')).toBe(0.25);
    expect(handTurns(30 * 60 * 24, 24, 'minute')).toBe(0.5);
    expect(handTurns(3 * 3600 * 24, 24, 'hour')).toBe(0.25);
    expect(handTurns(15 * 3600 * 24, 24, 'hour')).toBe(0.25);
  });
});
