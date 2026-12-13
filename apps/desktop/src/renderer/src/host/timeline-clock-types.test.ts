import { describe, expect, it } from 'vitest';
import * as gpuPass from '@render-riff/gpu-pass';
import * as timeline from '@render-riff/timeline';

// X1-6: gpu-pass keeps a structural copy of the timeline package's shader clock types (gpu-pass has
// no dependencies). These assignments fail to typecheck if the two drift apart.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const clockSame: Same<gpuPass.TimelineClock, timeline.TimelineShaderClock> = true;
const fieldsSame: Same<gpuPass.TimelineClockFields, timeline.TimelineClockFields> = true;

describe('timeline clock types', () => {
  it('gpu-pass and timeline agree structurally and behave the same', () => {
    expect(clockSame && fieldsSame).toBe(true);
    const f = { timelineTime: 1, timelineDt: 0.5 };
    expect(timeline.timelineFieldsOf(f)).toEqual(gpuPass.timelineFieldsOf(f));
    expect(timeline.timelineFieldsOf({ timelineTime: 1 })).toEqual(
      gpuPass.timelineFieldsOf({ timelineTime: 1 }),
    );
  });
});
