import { describe, expect, it } from 'vitest';
import { fakeFrames, fakeGpu } from '../engine/testing/fake-gpu';
import { RenderHost, type HostFrame } from './render-host';

const flush = () => new Promise((r) => setTimeout(r, 0));
const quietLog = { log: () => {}, warn: () => {}, error: () => {} };

function setup(o: { divisor?: number; fixedDt?: number } = {}) {
  const g = fakeGpu();
  const f = fakeFrames(); // 16 ms ticks
  const host = new RenderHost({
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    log: quietLog,
    ...o,
  });
  return { g, f, host };
}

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
    const [a, b] = await Promise.all([host.acquireDevice(), host.acquireDevice()]);
    expect(a).toBe(b);
    expect(g.rawGpu.requestAdapter).toHaveBeenCalledTimes(1);
    expect(g.adapter.requestDevice).toHaveBeenCalledTimes(1);
    const { format } = host.configureCanvas(g.canvas);
    expect(format).toBe('bgra8unorm');
    expect(g.context.configure).toHaveBeenCalledWith(
      expect.objectContaining({ device: a, format: 'bgra8unorm', alphaMode: 'opaque' }),
    );
  });

  it('one loop for all clients, called in order; no loop without clients', async () => {
    const { f, host } = setup();
    await host.acquireDevice();
    expect(f.pendingCount).toBe(0);
    const calls: string[] = [];
    const removeView = host.addClient({ order: 0, frame: () => void calls.push('view') });
    host.addClient({ order: -10, frame: () => void calls.push('sim') });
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
    await host.acquireDevice();
    const r = recorder();
    host.addClient(r.client);
    f.tick();
    f.tick();
    f.tick();
    const [a, b, c] = r.frames;
    expect(a).toMatchObject({ time: 0, steps: 1, fixedDt: 0.008, index: 0 });
    expect(b!.dt).toBeCloseTo(0.016, 9);
    expect(b!.time).toBeCloseTo(0.016, 9);
    expect(b!.steps).toBe(2);
    expect(c!.simDt).toBeCloseTo(0.016, 9);
    expect(host.stats()).toMatchObject({ rendered: 3, steps: 5, droppedSteps: 0 });
  });

  it('skips ticks below the target interval (divisor) and counts dropped catch-up steps', async () => {
    const { f, host } = setup({ divisor: 2, fixedDt: 0.016 });
    await host.acquireDevice();
    const r = recorder();
    host.addClient(r.client);
    for (let i = 0; i < 100; i++) f.tick();
    // after the interval estimate settles (16 ms ticks), every other tick renders
    const s = host.stats();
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
    await host.acquireDevice();
    host.addClient({ frame: () => void order.push('client') });
    const h = host.requestFrame(() => order.push('cancelled'));
    host.cancelFrame(h);
    host.requestFrame(() => order.push('shot'));
    f.tick();
    expect(order).toEqual(['early', 'shot', 'client']);
  });

  it('a throwing client does not stop the others or the loop', async () => {
    const { f, host } = setup();
    await host.acquireDevice();
    const r = recorder(1);
    host.addClient({
      frame: () => {
        throw new Error('boom');
      },
    });
    host.addClient(r.client);
    f.tick();
    f.tick();
    expect(r.frames.length).toBe(2);
  });

  it('device loss stops the loop, clears the device and notifies once', async () => {
    const { g, f, host } = setup();
    await host.acquireDevice();
    const seen: string[] = [];
    host.onDeviceLost((l) => seen.push(l.reason));
    host.addClient({ frame: () => {} });
    g.lose('unknown');
    await flush();
    expect(seen).toEqual(['unknown']);
    expect(host.device).toBeNull();
    expect(host.lost).toEqual({ reason: 'unknown', message: 'gone' });
    expect(f.pendingCount).toBe(0);
  });

  it('no WebGPU: acquire rejects; dispose destroys the device', async () => {
    const none = new RenderHost({ gpu: undefined, log: quietLog });
    await expect(none.acquireDevice()).rejects.toThrow(/WebGPU unavailable/);
    const { g, host } = setup();
    await host.acquireDevice();
    host.dispose();
    expect(g.device.destroy).toHaveBeenCalled();
    expect(host.device).toBeNull();
    await expect(host.acquireDevice()).rejects.toThrow(/disposed/);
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
    host.addPass(pass('b-transparent', 'transparent', log));
    const removeA = host.addPass(pass('a-opaque', 'opaque', log));
    host.addPass(pass('only-other', 'opaque', log, ['other']));
    await host.acquireDevice();
    const canvasTex = g.context.getCurrentTexture();
    host.addClient({ frame: () => void log.push('client') });
    host.addView({
      name: 'v',
      canvasSize: () => ({ width: 320, height: 200 }),
      output: () => canvasTex as unknown as GPUTexture,
      camera: () => null,
      afterSubmit: () => void log.push('afterSubmit'),
    });
    let once = 0;
    host.afterNextGraphFrame(() => void once++);
    f.tick();
    expect(log).toEqual(['client', 'a-opaque', 'b-transparent', 'afterSubmit']);
    expect(once).toBe(1);
    const json = host.graphJSON()!;
    expect(json.views[0]).toMatchObject({
      name: 'v',
      renderSize: { width: 1920, height: 1080 },
      passes: ['a-opaque', 'b-transparent', ...POST_PASSES, 'encode', 'present'],
    });
    expect(host.stats().render).toEqual({
      preset: '1080p',
      views: [{ name: 'v', width: 1920, height: 1080 }],
    });
    removeA();
    host.setRenderResolution('native');
    f.tick();
    expect(host.graphJSON()!.views[0]).toMatchObject({
      renderSize: { width: 320, height: 200 },
      passes: ['b-transparent', ...POST_PASSES, 'encode', 'present'],
    });
    expect(once).toBe(1);
    expect(() => host.setRenderResolution('8k' as never)).toThrow();
  });

  it('T405: linear rgba16float scene, encode into the canvas format, hud after encode, present last', async () => {
    const { g, f, host } = setup();
    const log: string[] = [];
    await host.acquireDevice();
    const canvasTex = g.context.getCurrentTexture();
    // a hud pass added after the host's own passes still runs before present
    host.addPass({ ...pass('h-hud', 'hud', log), writes: ['encoded'] });
    host.addPass(pass('o-overlay', 'overlay', log));
    host.addClient({ frame: () => {} });
    host.addView({
      name: 'v',
      canvasSize: () => ({ width: 320, height: 200 }),
      output: () => canvasTex as unknown as GPUTexture,
      camera: () => null,
    });
    f.tick();
    const json = host.graphJSON()!;
    expect(json.views[0]!.passes).toEqual([
      'o-overlay',
      ...POST_PASSES,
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
    ]);
    expect(json.passes.find((p) => p.name === 'present')).toMatchObject({
      queue: 'present',
      reads: ['encoded'],
      writes: ['output'],
    });
  });
});
