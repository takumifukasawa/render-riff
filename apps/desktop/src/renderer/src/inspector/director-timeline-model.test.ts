import { describe, expect, it } from 'vitest';
import type { TimelineSnapshot } from '../../../shared/timeline-files';
import {
  directorTimelineOptions,
  previewToggleState,
  timelineUsable,
} from './director-timeline-model';

const asset = {} as never;
const files: TimelineSnapshot = {
  seq: 3,
  timelines: [
    { name: 'a', status: 'ok', timeline: asset },
    { name: 'b', status: 'bad', problems: ['x'], kept: true },
    { name: 'c', status: 'unreadable', problem: 'EACCES' },
  ],
};

describe('directorTimelineOptions', () => {
  it('lists None and the files; unusable ones cannot be chosen', () => {
    const { options, missing } = directorTimelineOptions('a', files);
    expect(missing).toBe(false);
    expect(options.map((o) => o.label)).toEqual(['None', 'a', 'b (invalid)', 'c (invalid)']);
    expect(options.filter((o) => o.disabled).map((o) => o.value)).toEqual(['b', 'c']);
  });
  it('keeps a name with no file and marks it missing', () => {
    const { options, missing } = directorTimelineOptions('gone', files);
    expect(missing).toBe(true);
    expect(options.at(-1)).toEqual({ value: 'gone', label: 'gone (missing)' });
  });
  it('an invalid current file stays chosen (enabled)', () => {
    const { options } = directorTimelineOptions('b', files);
    expect(options.find((o) => o.value === 'b')?.disabled).toBe(false);
  });
  it('claims nothing missing before the files are known', () => {
    for (const f of [null, { seq: 0, timelines: [] }]) {
      const { options, missing } = directorTimelineOptions('x', f);
      expect(missing).toBe(false);
      expect(options.at(-1)).toEqual({ value: 'x', label: 'x' });
    }
  });
  it('an empty name is None, never missing', () => {
    expect(directorTimelineOptions('', files).missing).toBe(false);
  });
});

describe('previewToggleState', () => {
  const base = { timeline: 'a', files, playing: false, active: true, previewing: false };
  it('is enabled for a usable timeline and mirrors previewing', () => {
    expect(previewToggleState(base)).toEqual({ on: false, disabled: false, reason: null });
    expect(previewToggleState({ ...base, previewing: true }).on).toBe(true);
  });
  it('is disabled with a reason: no timeline, missing, invalid, unknown files, disabled director, Play', () => {
    const reasons = [
      { ...base, timeline: '' },
      { ...base, timeline: 'gone' },
      { ...base, timeline: 'b' },
      { ...base, files: null },
      { ...base, active: false },
      { ...base, playing: true },
    ].map((o) => previewToggleState(o));
    for (const r of reasons) {
      expect(r.disabled).toBe(true);
      expect(r.reason).toBeTruthy();
    }
    expect(new Set(reasons.map((r) => r.reason)).size).toBe(6);
  });
  it('timelineUsable is true only for an ok file', () => {
    expect(timelineUsable('a', files)).toBe(true);
    expect(timelineUsable('b', files)).toBe(false);
    expect(timelineUsable('', files)).toBe(false);
  });
});
