import { describe, expect, it, vi } from 'vitest';
import { captureFrameDebugger, createFrameDebuggerStore } from '../frame-debugger/store';
import { openInFrameDebugger } from './link';
import { createRenderGraphStore, describeRenderGraph } from './store';

const graph = (passes: string[], extra = '') =>
  ({
    version: 1,
    queues: [],
    resources: [],
    passes: [
      ...passes.map((name) => ({ name, enabled: true, failed: false, reads: [], writes: [] })),
    ],
    views: [{ name: 'game', passes, ranLastFrame: true, divisor: 1, extra }],
    issues: [],
  }) as never;

const capture = (passes: string[]) =>
  ({
    passes: passes.map((name) => ({ name, queue: 'post', snapshots: [] })),
    snapshots: [],
  }) as never;

describe('openInFrameDebugger (F3R)', () => {
  it('M2: describes first, so a pass enabled after the panel was hidden is not refused', async () => {
    let current = graph(['tonemap']);
    const rg = createRenderGraphStore(async () => current);
    await describeRenderGraph(rg); // the last time the panel was shown
    current = graph(['tonemap', 'fxaa']); // changed while hidden
    const fd = createFrameDebuggerStore(async () => capture(['tonemap', 'fxaa']));
    const r = await openInFrameDebugger(rg, fd, 'fxaa', () => {});
    expect(r).toEqual({ pass: 'fxaa', ok: true, message: null });
  });

  it('L1: a capture a few seconds old is taken again from the link', async () => {
    let t = 1000;
    const request = vi.fn(async () => capture(['tonemap']));
    const fd = createFrameDebuggerStore(request, () => t);
    const rg = createRenderGraphStore(async () => graph(['tonemap']));
    await captureFrameDebugger(fd);
    t += 5000;
    await openInFrameDebugger(rg, fd, 'tonemap', () => {});
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('L1: a graph change since the last link capture recaptures even when the capture is fresh', async () => {
    let t = 1000;
    let current = graph(['tonemap']);
    const request = vi.fn(async () => capture(['tonemap']));
    const fd = createFrameDebuggerStore(request, () => t);
    const rg = createRenderGraphStore(async () => current);
    await openInFrameDebugger(rg, fd, 'tonemap', () => {});
    t += 200;
    await openInFrameDebugger(rg, fd, 'tonemap', () => {});
    expect(request).toHaveBeenCalledTimes(1); // nothing changed: reuse
    current = graph(['tonemap'], 'changed');
    t += 200;
    await openInFrameDebugger(rg, fd, 'tonemap', () => {});
    expect(request).toHaveBeenCalledTimes(2);
  });
});
