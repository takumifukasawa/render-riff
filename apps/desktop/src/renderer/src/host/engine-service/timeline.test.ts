import { describe, expect, it } from 'vitest';
import { createTimelineLayer } from '@render-riff/scene';
import { createTimelineCore } from './timeline-core';
import { seekTick } from './timeline';

describe('TL08: timeline.seek target', () => {
  it('tick first, then frame, then seconds; null without a timeline', () => {
    const core = createTimelineCore(createTimelineLayer(), () => {});
    expect(seekTick(core, { seconds: 1 })).toBeNull();
    expect(seekTick(core, { tick: 5 })).toBe(5);
    Object.assign(core, { asset: { tickResolution: 1000 }, bound: { ticksPerFrame: 100 } });
    expect(seekTick(core, { frame: 3, seconds: 9 })).toBe(300);
    expect(seekTick(core, { seconds: 0.5 })).toBe(500);
    expect(seekTick(core, { seconds: Number.NaN })).toBeNull();
  });
});
