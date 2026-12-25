import { describe, expect, it } from 'vitest';
import { getGraphPass } from '@render-riff/render-graph';
import { fakeFrames, fakeGpu } from '../engine/testing/fake-gpu';
import {
  type HostFrame,
  createRenderHost,
  acquireDeviceRenderHost,
  configureCanvasRenderHost,
  addClientRenderHost,
  statsRenderHost,
  onDeviceLostRenderHost,
  deviceRenderHost,
  lostRenderHost,
  onDeviceRestoredRenderHost,
  graphRenderHost,
  addViewRenderHost,
  onRecoveryFailedRenderHost,
  onUncapturedErrorRenderHost,
  disposeRenderHost,
  addPassRenderHost,
  addPostPassRenderHost,
  afterNextGraphFrameRenderHost,
  graphJSONRenderHost,
  setRenderResolutionRenderHost,
  setDynamicResolutionRenderHost,
  DYN_RES_APPLIED,
  dynResBudgetMs,
  dynResScaleRenderHost,
  setDynResGpuMsForTestRenderHost,
  resetFailedPassesRenderHost,
  restartClockRenderHost,
  setTimelineRenderHost,
} from './render-host';
import { HOST_QUEUES } from './host-graph';

const flush = () => new Promise((r) => setTimeout(r, 0));
const quietLog = { log: () => {}, warn: () => {}, error: () => {} };

function setup(o: { divisor?: number; fixedDt?: number; recover?: boolean } = {}) {
  const g = fakeGpu();
  const f = fakeFrames(); // 16 ms ticks
  const host = createRenderHost({
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    log: quietLog,
    ...o,
  });
  return { g, f, host };
}

describe('host timings (R404)', () => {
  it('stats carry empty timings before a graph exists', () => {
    const { host } = setup();
    expect(statsRenderHost(host).timings).toEqual({
      source: 'none',
      frameSpanMs: null,
      passes: [],
    });
  });
});

function recorder(order?: number) {
  const frames: HostFrame[] = [];
  return {
    frames,
    client: {
      ...(order === undefined ? {} : { order }),
      frame: (fr: HostFrame) => void frames.push(fr),
    },
  };
}

describe('RenderHost', () => {
  it('acquires ONE device for every caller and configures canvases on it', async () => {
    const { g, host } = setup();
    const [a, b] = await Promise.all([
      acquireDeviceRenderHost(host),
      acquireDeviceRenderHost(host),
    ]);
    expect(a).toBe(b);
    expect(g.rawGpu.requestAdapter).toHaveBeenCalledTimes(1);
    expect(g.adapter.requestDevice).toHaveBeenCalledTimes(1);
    const { format } = configureCanvasRenderHost(host, g.canvas);
    expect(format).toBe('bgra8unorm');
    expect(g.context.configure).toHaveBeenCalledWith(
      expect.objectContaining({ device: a, format: 'bgra8unorm', alphaMode: 'opaque' }),
    );
  });

  it('one loop for all clients, called in order; no loop without clients', async () => {
    const { f, host } = setup();
    await acquireDeviceRenderHost(host);
    expect(f.pendingCount).toBe(0);
    const calls: string[] = [];
    const removeView = addClientRenderHost(host, {
      order: 0,
      frame: () => void calls.push('view'),
    });
    addClientRenderHost(host, { order: -10, frame: () => void calls.push('sim') });
    expect(f.pendingCount).toBe(1);
    f.tick();
    expect(calls).toEqual(['sim', 'view']);
    expect(f.pendingCount).toBe(1);
    removeView();
    f.tick();
    expect(calls).toEqual(['sim', 'view', 'sim']);
  });

  it('frames carry real time / dt and fixed simulation steps (accumulator)', async () => {
    const { f, host } = setup({ fixedDt: 0.008 });
    await acquireDeviceRenderHost(host);
    const r = recorder();
    addClientRenderHost(host, r.client);
    f.tick();
    f.tick();
    f.tick();
    const [a, b, c] = r.frames;
    expect(a).toMatchObject({ time: 0, steps: 1, fixedDt: 0.008, index: 0 });
    expect(b!.dt).toBeCloseTo(0.016, 9);
    expect(b!.time).toBeCloseTo(0.016, 9);
    expect(b!.steps).toBe(2);
    expect(c!.simDt).toBeCloseTo(0.016, 9);
    expect(statsRenderHost(host)).toMatchObject({ rendered: 3, steps: 5, droppedSteps: 0 });
  });

  it('TL09 setTimelineRenderHost: the clock lands on the frame being dispatched and later ones; null clears', async () => {
    const { f, host } = setup();
    await acquireDeviceRenderHost(host);
    const r = recorder(0);
    let next: { time: number; dt: number } | null = null;
    addClientRenderHost(host, { order: -10, frame: () => setTimelineRenderHost(host, next) });
    addClientRenderHost(host, r.client);
    f.tick();
    expect(r.frames[0]!.timelineTime).toBeUndefined();
    expect(r.frames[0]!.timelineDt).toBeUndefined();
    next = { time: 12.5, dt: 0.25 };
    f.tick();
    expect(r.frames[1]).toMatchObject({ timelineTime: 12.5, timelineDt: 0.25 });
    next = null;
    f.tick();
    expect('timelineTime' in r.frames[2]!).toBe(false);
    expect('timelineDt' in r.frames[2]!).toBe(false);
  });

  it('C403 restartClockRenderHost: time 0 on the next frame, real dt kept, no first-frame step', async () => {
    const { f, host } = setup({ fixedDt: 0.008 });
    await acquireDeviceRenderHost(host);
    const r = recorder();
    addClientRenderHost(host, r.client);
    for (let i = 0; i < 5; i++) f.tick();
    expect(r.frames.at(-1)!.time).toBeCloseTo(0.064, 9);
    restartClockRenderHost(host);
    f.tick();
    f.tick();
    const [a, b] = r.frames.slice(-2);
    expect(a).toMatchObject({ time: 0, steps: 2 });
    expect(a!.dt).toBeCloseTo(0.016, 9);
    expect(b!.time).toBeCloseTo(0.016, 9);
    expect(statsRenderHost(host).time).toBeCloseTo(0.016, 9);
  });

  it('skips ticks below the target interval (divisor) and counts dropped catch-up steps', async () => {
    const { f, host } = setup({ divisor: 2, fixedDt: 0.016 });
    await acquireDeviceRenderHost(host);
    const r = recorder();
    addClientRenderHost(host, r.client);
    for (let i = 0; i < 100; i++) f.tick();
    // after the interval estimate settles (16 ms ticks), every other tick renders
    const s = statsRenderHost(host);
    expect(s.ticks).toBe(100);
    expect(s.skipped).toBeGreaterThan(40);
    expect(r.frames.at(-1)!.dt).toBeCloseTo(0.032, 9);
    expect(r.frames.at(-1)!.steps).toBe(2);
  });

  it('one-shot frame callbacks run in the same loop, before the clients', async () => {
    const { f, host } = setup();
    const order: string[] = [];
    host.requestFrame(() => order.push('early')); // before the device: still runs
    expect(f.pendingCount).toBe(1);
    f.tick();
    expect(order).toEqual(['early']);
    expect(f.pendingCount).toBe(0);
    await acquireDeviceRenderHost(host);
    addClientRenderHost(host, { frame: () => void order.push('client') });
    const h = host.requestFrame(() => order.push('cancelled'));
    host.cancelFrame(h);
    host.requestFrame(() => order.push('shot'));
    f.tick();
    expect(order).toEqual(['early', 'shot', 'client']);
  });

  it('a throwing client does not stop the others or the loop', async () => {
    const { f, host } = setup();
    await acquireDeviceRenderHost(host);
    const r = recorder(1);
    addClientRenderHost(host, {
      frame: () => {
        throw new Error('boom');
      },
    });
    addClientRenderHost(host, r.client);
    f.tick();
    f.tick();
    expect(r.frames.length).toBe(2);
  });

  it('device loss stops the loop, clears the device and notifies once (recover: false)', async () => {
    const { g, f, host } = setup({ recover: false });
    await acquireDeviceRenderHost(host);
    const seen: string[] = [];
    onDeviceLostRenderHost(host, (l) => seen.push(l.reason));
    addClientRenderHost(host, { frame: () => {} });
    g.lose('unknown');
    await flush();
    expect(seen).toEqual(['unknown']);
    expect(deviceRenderHost(host)).toBeNull();
    expect(lostRenderHost(host)).toEqual({ reason: 'unknown', message: 'gone' });
    expect(f.pendingCount).toBe(0);
  });

  it('F6-R1: an uncaptured WebGPU error (a WGSL / pipeline error) reaches the listeners and the log', async () => {
    const { host } = setup();
    const device = await acquireDeviceRenderHost(host);
    const seen: string[] = [];
    const off = onUncapturedErrorRenderHost(host, (m) => seen.push(m));
    const call = (
      device.addEventListener as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls.find((c) => c[0] === 'uncapturederror');
    const fire = call![1] as (e: unknown) => void;
    fire({ error: { message: 'Error while parsing WGSL: bad token' } });
    off();
    fire({ error: { message: 'second' } });
    expect(seen).toEqual(['Error while parsing WGSL: bad token']);
  });

  it('device loss is recovered: new device, graph rebound, handlers in order, loop resumes', async () => {
    const { g, f, host } = setup();
    const first = await acquireDeviceRenderHost(host);
    const calls: string[] = [];
    onDeviceRestoredRenderHost(host, () => void calls.push('views'), 0);
    onDeviceRestoredRenderHost(
      host,
      async (d) => {
        // mid recovery: no loop, the stats say so
        expect(statsRenderHost(host).recovery.state).toBe('recovering');
        expect(f.pendingCount).toBe(0);
        await flush();
        calls.push(d === first ? 'WRONG' : 'engine');
      },
      -10,
    );
    const graph = graphRenderHost(host);
    const r = recorder();
    addClientRenderHost(host, r.client);
    f.tick();
    g.lose('destroyed');
    await flush();
    await flush();
    expect(calls).toEqual(['engine', 'views']);
    expect(deviceRenderHost(host)).not.toBe(first);
    expect(deviceRenderHost(host)).toBe(g.devices[1]);
    expect(lostRenderHost(host)).toBeNull();
    expect(graphRenderHost(host)).toBe(graph); // same graph object: declarations + passes stay
    expect(statsRenderHost(host).recovery).toMatchObject({
      state: 'ok',
      count: 0,
      lastReason: 'destroyed',
    });
    const before = r.frames.length;
    f.tick(); // first frame on the new device
    expect(r.frames.length).toBe(before + 1);
    expect(statsRenderHost(host).recovery.state).toBe('ok');
    // a second loss recovers again
    g.lose('unknown');
    await flush();
    await flush();
    expect(deviceRenderHost(host)).toBe(g.devices[2]);
  });

  it('measures device loss -> first rendered frame once a view renders', async () => {
    let now = 1000;
    const g = fakeGpu();
    const f = fakeFrames();
    const host = createRenderHost({
      gpu: g.gpu,
      requestFrame: f.requestFrame,
      cancelFrame: f.cancelFrame,
      log: quietLog,
      now: () => now,
    });
    await acquireDeviceRenderHost(host);
    const out = g.canvas;
    configureCanvasRenderHost(host, out);
    addClientRenderHost(host, { frame: () => {} });
    addViewRenderHost(host, {
      name: 'v',
      canvasSize: () => ({ width: 64, height: 36 }),
      output: () => g.context.getCurrentTexture() as unknown as GPUTexture,
      camera: () => null,
    });
    f.tick();
    g.lose('destroyed');
    await flush();
    await flush();
    now = 2100;
    f.tick();
    expect(statsRenderHost(host).recovery).toMatchObject({ state: 'ok', count: 1, lastMs: 1100 });
  });

  it('a restore handler that throws retries on a fresh device; gives up after the attempts', async () => {
    const g = fakeGpu();
    const f = fakeFrames();
    const host = createRenderHost({
      gpu: g.gpu,
      requestFrame: f.requestFrame,
      cancelFrame: f.cancelFrame,
      log: quietLog,
      recoverDelaysMs: [0],
      setTimeout: (cb) => setTimeout(cb, 0),
    });
    await acquireDeviceRenderHost(host);
    let n = 0;
    onDeviceRestoredRenderHost(host, () => {
      if (++n < 3) throw new Error('not yet');
    });
    g.lose('unknown');
    await new Promise((r) => setTimeout(r, 30));
    expect(n).toBe(3);
    expect(statsRenderHost(host).recovery.state).toBe('ok');
    expect(deviceRenderHost(host)).not.toBeNull();

    const failed: string[] = [];
    onRecoveryFailedRenderHost(host, (l) => failed.push(l.reason));
    onDeviceRestoredRenderHost(host, () => {
      throw new Error('never');
    });
    g.lose('unknown');
    await new Promise((r) => setTimeout(r, 80));
    expect(statsRenderHost(host).recovery.state).toBe('failed');
    expect(failed.length).toBe(1);
    expect(deviceRenderHost(host)).toBeNull();
  });

  it('panic: mode round trip (bypass / blackout toggle back to off)', () => {
    const { host } = setup();
    expect(host.panic.mode()).toBe('off');
    expect(host.panic.toggle('bypass')).toBe('bypass');
    expect(host.panic.toggle('blackout')).toBe('blackout');
    expect(host.panic.toggle('blackout')).toBe('off');
    host.panic.setMode('bypass');
    expect(statsRenderHost(host).panic).toBe('bypass');
    expect(statsRenderHost(host).postFallback).toBe(true);
    host.panic.setMode('off');
    expect(statsRenderHost(host).postFallback).toBe(false);
  });

  it('panic black (U04): the output is cleared to black after the graph drew; clients and graph keep running; off restores', async () => {
    const { g, f, host } = setup();
    await acquireDeviceRenderHost(host);
    const canvasTex = g.context.getCurrentTexture();
    let frames = 0;
    addClientRenderHost(host, { frame: () => void frames++ });
    addViewRenderHost(host, {
      name: 'v',
      canvasSize: () => ({ width: 64, height: 36 }),
      output: () => canvasTex as unknown as GPUTexture,
      camera: () => null,
    });
    const tickLabels = () => {
      g.renderPasses.length = 0;
      f.tick();
      return g.renderPasses.map((p) => p.label);
    };
    expect(tickLabels()).not.toContain('panic blackout');
    host.panic.setMode('blackout');
    const black = tickLabels();
    // the graph still drew this frame (present ran), then the black clear went over the output
    expect(black).toContain('present');
    expect(black[black.length - 1]).toBe('panic blackout');
    const clear = g.renderPasses[g.renderPasses.length - 1]!;
    const att = [...clear.colorAttachments][0]!;
    expect(att).toMatchObject({
      loadOp: 'clear',
      storeOp: 'store',
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
    });
    expect((att.view as unknown as { label?: string }).label).toBe('canvas');
    const before = frames;
    tickLabels();
    expect(frames).toBe(before + 1); // the simulation keeps running under black
    expect(statsRenderHost(host).panic).toBe('blackout');
    host.panic.toggle('blackout'); // release
    expect(tickLabels()).not.toContain('panic blackout');
    expect(statsRenderHost(host).panic).toBe('off');
  });

  it('no WebGPU: acquire rejects; dispose destroys the device', async () => {
    const none = createRenderHost({ gpu: undefined, log: quietLog });
    await expect(acquireDeviceRenderHost(none)).rejects.toThrow(/WebGPU unavailable/);
    const { g, host } = setup();
    await acquireDeviceRenderHost(host);
    disposeRenderHost(host);
    expect(g.device.destroy).toHaveBeenCalled();
    expect(deviceRenderHost(host)).toBeNull();
    await expect(acquireDeviceRenderHost(host)).rejects.toThrow(/disposed/);
  });
});

/** The post chain's passes in order (T407 / T409). */
const POST_PASSES = ['fullPass.scene', 'bloom', 'tonemap', 'fullPass.post', 'grade', 'gradeUser'];

describe('RenderHost render graph (T404)', () => {
  const pass = (name: string, queue: string, log: string[], views?: string[]) => ({
    name,
    queue,
    views,
    writes: ['scene'],
    encode: () => void log.push(name),
  });

  it('queues passes until the device exists, keeps their order, runs views after the clients, present last', async () => {
    const { g, f, host } = setup();
    const log: string[] = [];
    addPassRenderHost(host, pass('b-transparent', 'transparent', log));
    const removeA = addPassRenderHost(host, pass('a-opaque', 'opaque', log));
    addPassRenderHost(host, pass('only-other', 'opaque', log, ['other']));
    await acquireDeviceRenderHost(host);
    const canvasTex = g.context.getCurrentTexture();
    addClientRenderHost(host, { frame: () => void log.push('client') });
    addViewRenderHost(host, {
      name: 'v',
      canvasSize: () => ({ width: 320, height: 200 }),
      output: () => canvasTex as unknown as GPUTexture,
      camera: () => null,
      afterSubmit: () => void log.push('afterSubmit'),
    });
    let once = 0;
    afterNextGraphFrameRenderHost(host, () => void once++);
    f.tick();
    expect(log).toEqual(['client', 'a-opaque', 'b-transparent', 'afterSubmit']);
    expect(once).toBe(1);
    const json = graphJSONRenderHost(host)!;
    expect(json.views[0]).toMatchObject({
      name: 'v',
      renderSize: { width: 1920, height: 1080 },
      passes: ['a-opaque', 'b-transparent', ...POST_PASSES, 'post-fallback', 'encode', 'present'],
    });
    expect(statsRenderHost(host).render).toMatchObject({
      preset: '1080p',
      views: [{ name: 'v', width: 1920, height: 1080 }],
    });
    removeA();
    setRenderResolutionRenderHost(host, 'native');
    f.tick();
    expect(graphJSONRenderHost(host)!.views[0]).toMatchObject({
      renderSize: { width: 320, height: 200 },
      passes: ['b-transparent', ...POST_PASSES, 'post-fallback', 'encode', 'present'],
    });
    expect(once).toBe(1);
    expect(() => setRenderResolutionRenderHost(host, '8k' as never)).toThrow();
  });

  it('T420: aa.fxaa swaps `encode` for the fused FXAA encode; off runs no FXAA; a failed FXAA falls back', async () => {
    const { g, f, host } = setup();
    await acquireDeviceRenderHost(host);
    const canvasTex = g.context.getCurrentTexture();
    addClientRenderHost(host, { frame: () => {} });
    addViewRenderHost(host, {
      name: 'v',
      canvasSize: () => ({ width: 320, height: 200 }),
      output: () => canvasTex as unknown as GPUTexture,
      camera: () => null,
    });
    const passes = () => graphJSONRenderHost(host)!.views[0]!.passes;
    f.tick();
    expect(passes()).toContain('encode');
    expect(passes()).not.toContain('encode-fxaa');
    host.post.set('aa.fxaa', true);
    f.tick();
    expect(passes()).toContain('encode-fxaa');
    expect(passes()).not.toContain('encode');
    const fx = graphJSONRenderHost(host)!.passes.find((p) => p.name === 'encode-fxaa')!;
    expect(fx).toMatchObject({ queue: 'encode', reads: ['graded'], writes: ['encoded'] });
    // a pass disabled by an encode throw: the plain encode stands in again (#15)
    (getGraphPass(host.graph_!, 'encode-fxaa') as { encode?: () => void }).encode = () => {
      throw new Error('boom');
    };
    f.tick();
    f.tick();
    expect(passes()).toContain('encode');
    expect(passes()).not.toContain('encode-fxaa');
    host.post.set('aa.fxaa', false);
    f.tick();
    expect(passes()).toContain('encode');
  });

  it('T405: linear rgba16float scene, encode into the canvas format, hud after encode, present last', async () => {
    const { g, f, host } = setup();
    const log: string[] = [];
    await acquireDeviceRenderHost(host);
    const canvasTex = g.context.getCurrentTexture();
    // a hud pass added after the host's own passes still runs before present
    addPassRenderHost(host, { ...pass('h-hud', 'hud', log), writes: ['encoded'] });
    addPassRenderHost(host, pass('o-overlay', 'overlay', log));
    addClientRenderHost(host, { frame: () => {} });
    addViewRenderHost(host, {
      name: 'v',
      canvasSize: () => ({ width: 320, height: 200 }),
      output: () => canvasTex as unknown as GPUTexture,
      camera: () => null,
    });
    f.tick();
    const json = graphJSONRenderHost(host)!;
    expect(json.views[0]!.passes).toEqual([
      'o-overlay',
      ...POST_PASSES,
      'post-fallback',
      'encode',
      'h-hud',
      'present',
    ]);
    const res = Object.fromEntries(
      json.resources.map((r) => [r.name, r.kind === 'texture' ? r.format : null]),
    );
    expect(res).toMatchObject({
      scene: 'rgba16float',
      depth: 'depth32float',
      encoded: 'bgra8unorm',
      output: 'bgra8unorm',
    });
    const q = json.queues;
    expect(q.slice(-3)).toEqual(['encode', 'hud', 'present']);
    const enc = json.passes.find((p) => p.name === 'encode')!;
    // T407: encode reads the post output (`graded`), not the scene
    expect(enc).toMatchObject({ queue: 'encode', reads: ['graded'], writes: ['encoded'] });
    const post = json.passes.filter((p) => p.queue === 'post').map((p) => [p.name, p.reads]);
    expect(post).toEqual([
      ['fullPass.scene', ['scene']],
      ['bloom', ['scene']],
      ['tonemap', ['scene', 'bloomCombine']],
      ['fullPass.post', ['tonemapped']],
      ['grade', ['tonemapped']],
      ['gradeUser', ['gradeBuiltin']],
      ['post-fallback', ['scene']],
    ]);
    expect(json.passes.find((p) => p.name === 'present')).toMatchObject({
      queue: 'present',
      reads: ['encoded'],
      writes: ['output'],
    });
  });

  it('T421: a second view with its own rate divisor, queues and a monitor canvas; removed = not executed', async () => {
    const { g, f, host } = setup();
    const log: string[] = [];
    addPassRenderHost(host, pass('opaque-both', 'opaque', log));
    addPassRenderHost(host, pass('post-both', 'post', log));
    await acquireDeviceRenderHost(host);
    const tex = () => g.context.getCurrentTexture() as unknown as GPUTexture;
    addClientRenderHost(host, { frame: () => {} });
    let gameMonitor: GPUTexture | null = null;
    addViewRenderHost(host, {
      name: 'game',
      canvasSize: () => ({ width: 320, height: 180 }),
      output: tex,
      camera: () => null,
      monitor: () => gameMonitor,
    });
    const scene = {
      name: 'scene',
      canvasSize: () => ({ width: 320, height: 180 }),
      output: tex,
      camera: () => null,
      scale: 0.5,
      divisor: 2,
      queues: undefined as readonly string[] | undefined,
    };
    const removeScene = addViewRenderHost(host, scene);
    const passesOf = (name: string) =>
      graphJSONRenderHost(host)!.views.find((v) => v.name === name)?.passes ?? null;
    f.tick();
    // T407's post chain, then the test's own post pass; one encode per view
    const POST = [...POST_PASSES, 'post-fallback', 'post-both'];
    expect(passesOf('game')).toEqual(['opaque-both', ...POST, 'encode', 'present']);
    expect(passesOf('scene')).toEqual(['opaque-both', ...POST, 'encode', 'present']);
    expect(statsRenderHost(host).render.views).toContainEqual({
      name: 'scene',
      width: 960,
      height: 540,
    });
    for (let i = 0; i < 99; i++) f.tick();
    // the scene view renders on every other host frame (16 ms ticks), the game view on each
    const frames = statsRenderHost(host).viewFrames;
    expect(frames['game']).toBe(100);
    // (a few more at the start while the display-interval estimate settles from 8.3 to 16 ms)
    expect(frames['scene']).toBeGreaterThanOrEqual(49);
    expect(frames['scene']).toBeLessThanOrEqual(54);
    // the game view presents into its monitor canvas too, with the same letterboxed blit
    gameMonitor = tex();
    f.tick();
    expect(passesOf('game')).toEqual([
      'opaque-both',
      ...POST,
      'encode',
      'present',
      'present-monitor',
    ]);
    // both presents show the same final (encoded, sRGB) target
    expect(
      graphJSONRenderHost(host)!.passes.find((p) => p.name === 'present-monitor'),
    ).toMatchObject({
      queue: 'present',
      reads: ['encoded'],
      writes: ['monitor'],
    });
    // post off in the scene view: its queues leave `post` out
    scene.queues = HOST_QUEUES.filter((q) => q !== 'post');
    const seen = new Set<number>();
    for (let i = 0; i < 2; i++) {
      f.tick();
      seen.add(graphJSONRenderHost(host)!.views.length);
      if (passesOf('scene'))
        // post off: no post passes, `encode-raw` (from `scene`) instead of `encode`
        expect(passesOf('scene')).toEqual(['opaque-both', 'encode-raw', 'present']);
    }
    expect([...seen].sort()).toEqual([1, 2]); // skipped on one of the two frames
    removeScene();
    log.length = 0;
    for (let i = 0; i < 4; i++) f.tick();
    expect(graphJSONRenderHost(host)!.views.map((v) => v.name)).toEqual(['game']);
    expect(log).toEqual(Array(4).fill(['opaque-both', 'post-both']).flat());
    expect(statsRenderHost(host).viewFrames).toEqual({ game: 107 });
  });

  it('RA2: a monitor canvas that throws leaves the view drawn, and is reported once until it works again', async () => {
    const g = fakeGpu();
    const f = fakeFrames();
    const errors: unknown[][] = [];
    const host = createRenderHost({
      gpu: g.gpu,
      requestFrame: f.requestFrame,
      cancelFrame: f.cancelFrame,
      log: { ...quietLog, error: (...a: unknown[]) => void errors.push(a) },
    });
    await acquireDeviceRenderHost(host);
    const tex = () => g.context.getCurrentTexture() as unknown as GPUTexture;
    let broken = true;
    addClientRenderHost(host, { frame: () => {} });
    addViewRenderHost(host, {
      name: 'game',
      canvasSize: () => ({ width: 320, height: 180 }),
      output: tex,
      camera: () => null,
      monitor: () => {
        if (broken) throw new Error('monitor closed');
        return tex();
      },
    });
    const passes = () => graphJSONRenderHost(host)!.views.find((v) => v.name === 'game')!.passes;
    for (let i = 0; i < 3; i++) f.tick();
    expect(statsRenderHost(host).viewFrames).toEqual({ game: 3 });
    expect(passes()).toContain('present');
    expect(passes()).not.toContain('present-monitor');
    expect(errors).toHaveLength(1);
    broken = false;
    f.tick();
    expect(passes()).toContain('present-monitor');
    broken = true;
    f.tick();
    f.tick();
    expect(errors).toHaveLength(2);
  });

  it('R401: a pass disabled by an encode throw gets another try when panic goes back to off', async () => {
    const { g, f, host } = setup();
    let throws = true;
    const ran: number[] = [];
    addPassRenderHost(host, {
      name: 'flaky',
      queue: 'opaque',
      writes: ['scene'],
      encode: () => {
        if (throws) throw new Error('boom');
        ran.push(1);
      },
    });
    await acquireDeviceRenderHost(host);
    const canvasTex = g.context.getCurrentTexture();
    addClientRenderHost(host, { frame: () => {} });
    addViewRenderHost(host, {
      name: 'v',
      canvasSize: () => ({ width: 320, height: 200 }),
      output: () => canvasTex as unknown as GPUTexture,
      camera: () => null,
    });
    f.tick();
    expect(statsRenderHost(host).failedPasses).toEqual(['flaky']);
    throws = false; // the fix
    f.tick();
    expect(statsRenderHost(host).failedPasses).toEqual(['flaky']); // stays disabled
    host.panic.setMode('bypass');
    f.tick();
    expect(statsRenderHost(host).failedPasses).toEqual(['flaky']);
    host.panic.setMode('off');
    f.tick();
    expect(statsRenderHost(host).failedPasses).toEqual([]);
    expect(ran.length).toBeGreaterThan(0);
    // the explicit reset (after a successful apply) works the same way
    throws = true;
    f.tick();
    expect(statsRenderHost(host).failedPasses).toEqual(['flaky']);
    throws = false;
    resetFailedPassesRenderHost(host);
    f.tick();
    expect(statsRenderHost(host).failedPasses).toEqual([]);
  });
});

describe('dynamic resolution (T419a)', () => {
  it('T419R: the budget is the host TimeSkipper target (real display interval x host divisor) x the view divisor', () => {
    // 60 Hz display, host every 2nd interval -> 33.3 ms, not a fixed 16.7 ms
    expect(dynResBudgetMs({ intervalMs: 1000 / 60, divisor: 2 }, 1)).toBeCloseTo(1000 / 30, 6);
    // 120 Hz display at full rate -> 8.3 ms
    expect(dynResBudgetMs({ intervalMs: 1000 / 120, divisor: 1 }, 1)).toBeCloseTo(1000 / 120, 6);
    // a view rendering every 2nd host frame doubles it
    expect(dynResBudgetMs({ intervalMs: 1000 / 60, divisor: 1 }, 2)).toBeCloseTo(1000 / 30, 6);
    expect(dynResBudgetMs({ intervalMs: 1000 / 60, divisor: 1 }, 0)).toBeCloseTo(1000 / 60, 6);
  });

  async function withViews() {
    const { g, f, host } = setup();
    await acquireDeviceRenderHost(host);
    const tex = g.context.getCurrentTexture() as unknown as GPUTexture;
    addClientRenderHost(host, { frame: () => {} });
    for (const [name, dynamicResolution] of [
      ['game', true],
      ['scene', false],
    ] as const)
      addViewRenderHost(host, {
        name,
        dynamicResolution,
        canvasSize: () => ({ width: 64, height: 36 }),
        output: () => tex,
        camera: () => null,
      });
    return { f, host };
  }

  it('is off by default: no controller state, scale 1 everywhere', async () => {
    const { f, host } = await withViews();
    f.tick();
    expect(statsRenderHost(host).render.dynRes).toEqual({
      enabled: false,
      applied: DYN_RES_APPLIED,
      views: [],
    });
    expect(host.lastViews.map((v) => v.activeScale ?? 1)).toEqual([1, 1]);
  });

  it('on: only the opted-in view gets a controller; the applied scale stays 1.0 (no GPU timestamps -> 1.0)', async () => {
    const { f, host } = await withViews();
    setDynamicResolutionRenderHost(host, true);
    f.tick();
    f.tick();
    expect(statsRenderHost(host).render.dynRes).toEqual({
      enabled: true,
      applied: true,
      views: [{ name: 'game', scale: 1 }],
    });
    expect(host.lastViews.map((v) => v.activeScale ?? 1)).toEqual([1, 1]);
    setDynamicResolutionRenderHost(host, false);
    expect(statsRenderHost(host).render.dynRes.views).toEqual([]);
  });

  it('T419c: over budget the Game view scale drops (applied the frame after the step); the Scene view stays 1; off restores 1', async () => {
    const { f, host } = await withViews();
    setDynResGpuMsForTestRenderHost(host, 100); // far above the 60 Hz budget
    setDynamicResolutionRenderHost(host, true);
    for (let i = 0; i < 12; i++) f.tick();
    const game = statsRenderHost(host).render.dynRes.views.find((v) => v.name === 'game')!;
    expect(game.scale).toBeLessThan(1);
    f.tick();
    const [g, s] = host.lastViews.map((v) => v.activeScale ?? 1);
    expect(g).toBeLessThan(1);
    expect(s).toBe(1);
    expect(dynResScaleRenderHost(host, 'game')).toBe(g);
    expect(dynResScaleRenderHost(host, 'scene')).toBe(1);
    setDynamicResolutionRenderHost(host, false);
    f.tick();
    expect(host.lastViews.map((v) => v.activeScale ?? 1)).toEqual([1, 1]);
    expect(dynResScaleRenderHost(host, 'game')).toBe(1);
  });

  it('T419c: off is identical: the forced GPU time changes nothing while the param is off', async () => {
    const { f, host } = await withViews();
    setDynResGpuMsForTestRenderHost(host, 100);
    for (let i = 0; i < 40; i++) f.tick();
    expect(host.lastViews.map((v) => v.activeScale ?? 1)).toEqual([1, 1]);
    expect(statsRenderHost(host).render.dynRes.views).toEqual([]);
  });
});

describe('user post passes (G5)', () => {
  const start = async (add: (host: ReturnType<typeof setup>['host']) => void, early = false) => {
    const { g, f, host } = setup();
    if (early) add(host);
    await acquireDeviceRenderHost(host);
    if (!early) add(host);
    const canvasTex = g.context.getCurrentTexture();
    addClientRenderHost(host, { frame: () => {} });
    addViewRenderHost(host, {
      name: 'v',
      canvasSize: () => ({ width: 320, height: 200 }),
      output: () => canvasTex as unknown as GPUTexture,
      camera: () => null,
    });
    f.tick();
    const passes = () => graphJSONRenderHost(host)!.views[0]!.passes;
    return { host, f, passes };
  };
  const code = (name: string, encode: () => void = () => {}) => ({ name, queue: 'post', encode });

  it.each([true, false])(
    'take their place whether added before the device or not (%s)',
    async (early) => {
      const { passes } = await start((host) => {
        addPostPassRenderHost(host, { point: 'final', priority: 2, pass: code('f2') });
        addPostPassRenderHost(host, { point: 'final', priority: 1, pass: code('f1') });
        addPostPassRenderHost(host, { point: 'beforeBloom', priority: 0, pass: code('b') });
        addPostPassRenderHost(host, { point: 'afterTonemap', priority: 0, pass: code('t') });
        expect(() =>
          addPostPassRenderHost(host, { point: 'final', priority: 0, pass: code('t') }),
        ).toThrow(/duplicate/);
      }, early);
      expect(passes()).toEqual([
        ...['fullPass.scene', 'b', 'bloom', 'tonemap', 'fullPass.post', 't', 'grade', 'gradeUser'],
        ...['f1', 'f2', 'post-fallback', 'encode', 'present'],
      ]);
    },
  );

  it('one that throws is skipped alone; a failed built-in pass still brings the fallback', async () => {
    let throws = true;
    let ran = 0;
    const { host, f, passes } = await start((h) => {
      addPostPassRenderHost(h, {
        point: 'beforeBloom',
        priority: 0,
        pass: code('bad', () => {
          if (throws) throw new Error('boom');
        }),
      });
      addPostPassRenderHost(h, {
        point: 'final',
        priority: 0,
        pass: code('good', () => void ran++),
      });
    });
    f.tick();
    expect(statsRenderHost(host)).toMatchObject({
      failedPasses: ['bad'],
      skippedPasses: ['bad'],
      postFallback: false,
    });
    expect(passes()).toEqual([...POST_PASSES, ...['good', 'post-fallback', 'encode', 'present']]);
    expect(ran).toBeGreaterThan(1);
    // the next successful apply gives it another try
    throws = false;
    resetFailedPassesRenderHost(host);
    f.tick();
    expect(passes()).toContain('bad');
    // an unmarked pass of the queue: as before
    addPassRenderHost(
      host,
      code('unmarked', () => {
        throw new Error('boom');
      }),
      { after: 'tonemap' },
    );
    f.tick();
    f.tick();
    expect(statsRenderHost(host)).toMatchObject({ failedPasses: ['unmarked'], postFallback: true });
  });

  it('panic bypass removes them; the remover takes one out (pending or not)', async () => {
    let removePending = () => {};
    let remove = () => {};
    const { host, f, passes } = await start((h) => {
      removePending = addPostPassRenderHost(h, { point: 'final', priority: 0, pass: code('p') });
      removePending();
      remove = addPostPassRenderHost(h, { point: 'final', priority: 0, pass: code('q') });
    }, true);
    expect(passes()).not.toContain('p');
    expect(passes()).toContain('q');
    host.panic.setMode('bypass');
    f.tick();
    expect(passes()).toEqual(['post-fallback', 'encode', 'present']);
    host.panic.setMode('off');
    f.tick();
    expect(passes()).toContain('q');
    remove();
    f.tick();
    expect(passes()).toEqual([...POST_PASSES, 'post-fallback', 'encode', 'present']);
  });
});
