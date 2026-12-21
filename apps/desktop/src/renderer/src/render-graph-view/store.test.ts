import { describe, expect, it } from 'vitest';
import type { HostGraphJSON } from './model';
import {
  connectRenderGraph,
  createRenderGraphStore,
  hudTickRenderGraph,
  selectPassRenderGraph,
  setOptionsRenderGraph,
  type RenderGraphHud,
} from './store';

const json = (passes = ['geometry', 'tonemap']): HostGraphJSON => ({
  version: 1,
  queues: ['opaque'],
  resources: [],
  passes: passes.map((name) => ({
    name,
    queue: 'opaque',
    reads: [],
    writes: [],
    views: null,
    enabled: true,
    failed: false,
  })),
  views: [
    {
      name: 'game',
      resolution: { width: 1920, height: 1080 },
      scale: 1,
      renderSize: { width: 1920, height: 1080 },
      queues: null,
      exclude: [],
      passes,
      ranLastFrame: true,
      divisor: 1,
      dynamic: false,
    },
  ],
});

const hud = (frames: number): RenderGraphHud => ({
  timings: { source: 'gpu', passes: [{ name: 'game/geometry', gpuMs: 0.5, cpuMs: 0.1 }] },
  viewFrames: { game: frames },
});

/** A store whose describe counts calls and answers `reply` (resolved at once). */
function setup(reply: () => HostGraphJSON | null = () => json()) {
  const calls = { n: 0 };
  let t = 0;
  const s = createRenderGraphStore(
    async () => {
      calls.n++;
      return reply();
    },
    () => t,
  );
  return { s, calls, advance: (ms: number) => (t += ms) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A fake page: presence + hud.tick subscription the store connects to. */
function page(shown: boolean) {
  const presence = { shown, cbs: new Set<() => void>() };
  const hudCbs = new Set<(h: RenderGraphHud) => void>();
  return {
    deps: {
      isShown: () => presence.shown,
      subscribeShown: (cb: () => void) => {
        presence.cbs.add(cb);
        return () => void presence.cbs.delete(cb);
      },
      subscribeHud: (cb: (h: RenderGraphHud) => void) => {
        hudCbs.add(cb);
        return () => void hudCbs.delete(cb);
      },
    },
    setShown(v: boolean) {
      presence.shown = v;
      for (const cb of [...presence.cbs]) cb();
    },
    tick(h: RenderGraphHud) {
      for (const cb of [...hudCbs]) cb(h);
    },
    hudListeners: () => hudCbs.size,
  };
}

describe('render graph store: describe only while the panel is shown', () => {
  it('asks once when shown, then on every 2nd hud tick (2 Hz at the 4 Hz HUD)', async () => {
    const { s, calls } = setup();
    const p = page(true);
    const off = connectRenderGraph(s, p.deps);
    await flush();
    expect(calls.n).toBe(1);
    for (let i = 0; i < 8; i++) {
      p.tick(hud(i * 15));
      await flush();
    }
    expect(calls.n).toBe(1 + 4);
    off();
  });

  it('never asks while hidden or closed, and stops listening to the HUD', async () => {
    const { s, calls } = setup();
    const p = page(false);
    const off = connectRenderGraph(s, p.deps);
    for (let i = 0; i < 8; i++) p.tick(hud(i));
    await flush();
    expect(calls.n).toBe(0);
    expect(p.hudListeners()).toBe(0);

    p.setShown(true);
    await flush();
    expect(calls.n).toBe(1);
    expect(p.hudListeners()).toBe(1);

    p.setShown(false);
    for (let i = 0; i < 8; i++) p.tick(hud(i));
    await flush();
    expect(calls.n).toBe(1);
    expect(p.hudListeners()).toBe(0);
    off();
    p.setShown(true);
    await flush();
    expect(calls.n).toBe(1);
  });

  it('does not stack requests while one is in flight', async () => {
    let resolve: (v: HostGraphJSON) => void = () => {};
    const calls = { n: 0 };
    const s = createRenderGraphStore(
      () =>
        new Promise<HostGraphJSON | null>((r) => {
          calls.n++;
          resolve = r;
        }),
    );
    const p = page(true);
    connectRenderGraph(s, p.deps);
    for (let i = 0; i < 6; i++) p.tick(hud(i));
    expect(calls.n).toBe(1);
    resolve(json());
    await flush();
    p.tick(hud(7));
    p.tick(hud(8));
    expect(calls.n).toBe(2);
  });
});

describe('render graph store: state', () => {
  it('keeps the json object when the reply is the same text (rows are not rebuilt)', async () => {
    const { s } = setup();
    const p = page(true);
    connectRenderGraph(s, p.deps);
    await flush();
    const first = s.state.json;
    expect(first?.passes.map((x) => x.name)).toEqual(['geometry', 'tonemap']);
    p.tick(hud(0));
    p.tick(hud(15));
    await flush();
    expect(s.state.json).toBe(first);
  });

  it('a null reply (no output graph) and a failed request are shown as status', async () => {
    let mode: 'null' | 'throw' = 'null';
    const s = createRenderGraphStore(async () => {
      if (mode === 'throw') throw new Error('output window is not linked');
      return null;
    });
    const p = page(true);
    connectRenderGraph(s, p.deps);
    await flush();
    expect(s.state.status).toBe('empty');
    mode = 'throw';
    p.tick(hud(0));
    p.tick(hud(1));
    await flush();
    expect(s.state.status).toBe('error');
    expect(s.state.error).toMatch(/not linked/);
  });

  it('keeps timings from each tick and view rates from the frame counter difference', async () => {
    const { s, advance } = setup();
    const p = page(true);
    connectRenderGraph(s, p.deps);
    p.tick(hud(100));
    expect(s.state.timings?.passes[0]?.name).toBe('game/geometry');
    expect(s.state.rates).toEqual({});
    advance(250);
    p.tick(hud(115));
    expect(s.state.rates.game).toBeCloseTo(60);
  });

  it('hudTickRenderGraph works without connect (the 4 Hz path alone)', () => {
    const { s, calls, advance } = setup();
    hudTickRenderGraph(s, hud(0));
    advance(500);
    hudTickRenderGraph(s, hud(30));
    expect(s.state.rates.game).toBeCloseTo(60);
    expect(calls.n).toBe(1);
  });

  it('selects a pass by name and keeps the view options', () => {
    const { s } = setup();
    selectPassRenderGraph(s, 'tonemap');
    setOptionsRenderGraph(s, { showBuffers: true, view: 'game' });
    expect(s.state.selected).toBe('tonemap');
    expect(s.state.options).toMatchObject({ showBuffers: true, view: 'game', hideDisabled: false });
    selectPassRenderGraph(s, null);
    expect(s.state.selected).toBeNull();
  });
});
