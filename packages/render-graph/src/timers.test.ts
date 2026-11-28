import { describe, expect, it } from 'vitest';
import { createRenderGraph, addGraphPass, runGraphFrame, graphTimings } from './graph';
import {
  markerDurations,
  createPassTimers,
  beginTimersFrame,
  markTimer,
  endTimersFrame,
  afterSubmitTimers,
  passTimerStats,
  createFrameSpan,
  trackFrameSpan,
  frameSpanPending,
} from './timers';
import { fakeDevice, fakeEncoder } from './testing/fake-gpu';

describe('markerDurations', () => {
  it('labels intervals between consecutive markers, skipping view starts and bad values', () => {
    const stamps = [0n, 1_000_000n, 3_500_000n, 10n, 2_000_010n];
    const labels = [null, 'game/a', 'game/b', null, 'scene/a'];
    expect([...markerDurations(stamps, labels)]).toEqual([
      ['game/a', 1],
      ['game/b', 2.5],
      ['scene/a', 2],
    ]);
    expect(markerDurations([5n, 1n], [null, 'x']).size).toBe(0); // negative
  });
});

describe('PassTimers', () => {
  it('writes one marker per view start and per pass, resolves once, averages', async () => {
    const device = fakeDevice(['timestamp-query']);
    const t = createPassTimers(device, 2, 2);
    const enc = fakeEncoder();
    beginTimersFrame(t, 3); // grows past the initial capacity of 2
    markTimer(t, enc, null);
    markTimer(t, enc, 'game/a');
    markTimer(t, enc, 'game/b');
    endTimersFrame(t, enc);
    expect(enc.log.calls.filter((c) => c === 'compute render-graph marker')).toHaveLength(3);
    expect(enc.log.calls.slice(-2)).toEqual(['resolveQuerySet', 'copyBufferToBuffer']);
    expect(device.log.calls).toContain('createQuerySet 4');
    afterSubmitTimers(t);
    await Promise.resolve();
    await Promise.resolve();
    // the fake mapped range is zeros: 0 ms per pass
    expect(passTimerStats(t)['game/a']).toMatchObject({ gpuMs: 0, gpuMsRaw: 0 });
  });

  it('marker passes dispatch work (an empty pass writes no timestamp on Dawn / Metal: P02)', async () => {
    const device = fakeDevice(['timestamp-query']);
    const t = createPassTimers(device, 2, 4);
    for (let frame = 0; frame < 3; frame++) {
      const enc = fakeEncoder(device.log);
      const from = device.log.calls.length;
      beginTimersFrame(t, 2);
      markTimer(t, enc, null);
      markTimer(t, enc, 'game/a');
      endTimersFrame(t, enc);
      const calls = device.log.calls.slice(from);
      // every marker pass is followed by a 1-workgroup dispatch
      const markers = calls.flatMap((c, i) => (c === 'compute render-graph marker' ? [i] : []));
      expect(markers).toHaveLength(2);
      for (const i of markers) expect(calls[i + 1]).toBe('dispatch 1x1x1');
      afterSubmitTimers(t);
      await Promise.resolve();
      await Promise.resolve();
    }
    // bounded overhead: one pipeline and one query set for the timers' lifetime
    const created = device.log.calls.filter(
      (c) => c.startsWith('createComputePipeline') || c.startsWith('createQuerySet'),
    );
    expect(created).toEqual(['createComputePipeline render-graph marker', 'createQuerySet 4']);
  });

  it('is inert without timestamp-query', () => {
    const t = createPassTimers(fakeDevice());
    const enc = fakeEncoder();
    beginTimersFrame(t, 4);
    markTimer(t, enc, null);
    endTimersFrame(t, enc);
    expect(t.source).toBe('none');
    expect(enc.log.calls).toEqual([]);
  });
});

describe('FrameSpan', () => {
  it('measures submit -> onSubmittedWorkDone and caps in-flight samples', async () => {
    let now = 0;
    const span = createFrameSpan(2, () => now, 2);
    const resolvers: Array<() => void> = [];
    const queue = {
      onSubmittedWorkDone: () => new Promise<undefined>((r) => resolvers.push(() => r(undefined))),
    };
    trackFrameSpan(span, queue);
    now = 1;
    trackFrameSpan(span, queue);
    trackFrameSpan(span, queue); // over the cap: not sampled
    expect(frameSpanPending(span)).toBe(2);
    now = 5;
    resolvers.forEach((r) => r());
    await Promise.resolve();
    expect(span.msRaw).toBe(4);
    expect(span.ms).toBe(4.5);
    expect(frameSpanPending(span)).toBe(0);
  });

  it('graph.afterSubmit(queue) feeds the frame span and timings()', async () => {
    const device = fakeDevice();
    const g = createRenderGraph({ device });
    addGraphPass(g, { name: 'a', queue: 'opaque', encode: () => {} });
    runGraphFrame(g, [{ name: 'game', camera: null, resolution: { width: 16, height: 9 } }], {
      time: 0,
      dt: 0,
      frameIndex: 0,
    });
    expect(frameSpanPending(g.frameSpan)).toBe(1);
    (device.queue as unknown as { flushDone(): void }).flushDone();
    await Promise.resolve();
    const tm = graphTimings(g);
    expect(tm.source).toBe('none');
    expect(tm.frameSpanMs).not.toBeNull();
    expect(tm.passes['game/a']?.cpuMs).not.toBeNull();
  });
});
