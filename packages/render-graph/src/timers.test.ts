import { describe, expect, it } from 'vitest';
import { RenderGraph } from './graph';
import { FrameSpan, markerDurations, PassTimers } from './timers';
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
    const t = new PassTimers(device, 2, 2);
    const enc = fakeEncoder();
    t.beginFrame(3); // grows past the initial capacity of 2
    t.mark(enc, null);
    t.mark(enc, 'game/a');
    t.mark(enc, 'game/b');
    t.endFrame(enc);
    expect(enc.log.calls.filter((c) => c === 'compute render-graph marker')).toHaveLength(3);
    expect(enc.log.calls.slice(-2)).toEqual(['resolveQuerySet', 'copyBufferToBuffer']);
    expect(device.log.calls).toContain('createQuerySet 4');
    t.afterSubmit();
    await Promise.resolve();
    await Promise.resolve();
    // the fake mapped range is zeros: 0 ms per pass
    expect(t.stats()['game/a']).toMatchObject({ gpuMs: 0, gpuMsRaw: 0 });
  });

  it('is inert without timestamp-query', () => {
    const t = new PassTimers(fakeDevice());
    const enc = fakeEncoder();
    t.beginFrame(4);
    t.mark(enc, null);
    t.endFrame(enc);
    expect(t.source).toBe('none');
    expect(enc.log.calls).toEqual([]);
  });
});

describe('FrameSpan', () => {
  it('measures submit -> onSubmittedWorkDone and caps in-flight samples', async () => {
    let now = 0;
    const span = new FrameSpan(2, () => now, 2);
    const resolvers: Array<() => void> = [];
    const queue = {
      onSubmittedWorkDone: () => new Promise<undefined>((r) => resolvers.push(() => r(undefined))),
    };
    span.track(queue);
    now = 1;
    span.track(queue);
    span.track(queue); // over the cap: not sampled
    expect(span.pending).toBe(2);
    now = 5;
    resolvers.forEach((r) => r());
    await Promise.resolve();
    expect(span.msRaw).toBe(4);
    expect(span.ms).toBe(4.5);
    expect(span.pending).toBe(0);
  });

  it('graph.afterSubmit(queue) feeds the frame span and timings()', async () => {
    const device = fakeDevice();
    const g = new RenderGraph({ device });
    g.add({ name: 'a', queue: 'opaque', encode: () => {} });
    g.runFrame([{ name: 'game', camera: null, resolution: { width: 16, height: 9 } }], {
      time: 0,
      dt: 0,
      frameIndex: 0,
    });
    expect(g.frameSpan.pending).toBe(1);
    (device.queue as unknown as { flushDone(): void }).flushDone();
    await Promise.resolve();
    const tm = g.timings();
    expect(tm.source).toBe('none');
    expect(tm.frameSpanMs).not.toBeNull();
    expect(tm.passes['game/a']?.cpuMs).not.toBeNull();
  });
});
