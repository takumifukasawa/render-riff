import { describe, expect, it } from 'vitest';
import {
  countRenderedFibersSoak,
  createSoakCounters,
  snapshotSoak,
  wrapGpuDeviceSoak,
  wrapTimersSoak,
} from './soak-probes';

describe('soak probes (P01)', () => {
  it('tracks live intervals and pending timeouts', async () => {
    const c = createSoakCounters();
    type Fn = (...a: unknown[]) => unknown;
    const t = {
      setInterval: globalThis.setInterval as unknown as Fn,
      clearInterval: globalThis.clearInterval as unknown as (id: unknown) => void,
      setTimeout: globalThis.setTimeout as unknown as Fn,
      clearTimeout: globalThis.clearTimeout as unknown as (id: unknown) => void,
    };
    wrapTimersSoak(t, c);
    const a = t.setInterval(() => {}, 1000);
    const b = t.setInterval(() => {}, 1000);
    t.clearInterval(a);
    expect(c.intervals.size).toBe(1);
    t.clearInterval(b);
    await new Promise<void>((r) => t.setTimeout(() => r(), 1));
    const pending = t.setTimeout(() => {}, 10_000);
    expect(snapshotSoak(c, null).timers).toMatchObject({
      liveIntervals: 0,
      liveTimeouts: 1,
      intervalsCreated: 2,
      timeoutsCreated: 2,
    });
    t.clearTimeout(pending);
    expect(c.timeouts.size).toBe(0);
  });

  it('counts GPU objects and their destroy() once', () => {
    const c = createSoakCounters();
    const proto: Record<string, unknown> = {
      createBuffer: () => ({ destroy: () => {} }),
      createRenderPipeline: () => ({}),
    };
    wrapGpuDeviceSoak(proto, c);
    const buf = (proto['createBuffer'] as () => { destroy(): void })();
    (proto['createBuffer'] as () => unknown)();
    (proto['createRenderPipeline'] as () => unknown)();
    buf.destroy();
    buf.destroy();
    expect(c.gpu['Buffer']).toEqual({ created: 2, destroyed: 1 });
    expect(c.gpu['RenderPipeline']).toEqual({ created: 1, destroyed: 0 });
  });

  it('counts function fibers whose props or state changed', () => {
    const old = {
      tag: 0,
      child: null,
      sibling: null,
      alternate: null,
      memoizedProps: 1,
      memoizedState: 1,
    };
    const same = { ...old, alternate: old };
    const changed = { ...old, memoizedProps: 2, alternate: old };
    const host = {
      tag: 5,
      child: same,
      sibling: null,
      alternate: null,
      memoizedProps: 0,
      memoizedState: 0,
    };
    same.sibling = changed as never;
    expect(countRenderedFibersSoak(host as never)).toBe(1);
  });
});
