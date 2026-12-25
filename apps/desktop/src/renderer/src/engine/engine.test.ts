// G2c: the Engine runs the `freeParticles` effect as a VFX lane (fake WebGPU; the real lane code).
import { describe, expect, it, vi } from 'vitest';
import type { CompiledVfxModule, LaneGpu } from '@render-riff/vfx';
import {
  describeStatus,
  type EngineStatus,
  type FreeLaneSource,
  createEngine,
  initEngine,
  startEngine,
  stopEngine,
  getStatusEngine,
  setMidiSourceEngine,
  applyComputeEngine,
  getStatsEngine,
  supersedeEngine,
  applyRenderEngine,
  subscribeEngine,
  disposeEngine,
  resetParticlesEngine,
  setFreeParticlesPausedEngine,
  isFreeParticlesPausedEngine,
} from './engine';
import { fakeFrames, fakeGpu } from './testing/fake-gpu';
import { resolveFreeEffect } from '../host/free-particles-apply';
import { addViewRenderHost } from '../host/render-host';
import defaultGlsl from '../fixtures/acceleration-default.glsl?raw';
import defaultModule from '../fixtures/free-acceleration-default.json';

vi.stubGlobal('GPUBufferUsage', {
  MAP_READ: 1,
  MAP_WRITE: 2,
  COPY_SRC: 4,
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
  QUERY_RESOLVE: 512,
});
vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
vi.stubGlobal('GPUMapMode', { READ: 1, WRITE: 2 });
vi.stubGlobal('GPUTextureUsage', {
  COPY_SRC: 1,
  COPY_DST: 2,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

const effect = (() => {
  const r = resolveFreeEffect(defaultGlsl, defaultModule as unknown as CompiledVfxModule);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.effect;
})();
/** A lane whose post kernel is `code` (the fake compiles `BROKEN` to an error). */
const lane = (code: string): FreeLaneSource => ({ effect, post: code });
const PARTICLE_BYTES = 1_000_000 * 80;

function setup(fixedDt = 0.016) {
  const g = fakeGpu();
  const f = fakeFrames();
  const log = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const engine = createEngine({
    initialLane: { effect, post: null },
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    // fakeFrames ticks 16 ms apart: one fixed simulation step per tick
    fixedDt,
    log,
  });
  /** Post kernels set in compute passes (one per lane step; only post holds the module). */
  const posts = () =>
    (g.computeSetPipeline as { code: string }[]).filter((p) =>
      p.code.includes('vm_acceleration_module'),
    );
  const live = () => engine.slots.compute.live?.value as LaneGpu | undefined;
  return { g, f, engine, posts, live, log };
}

describe('Engine (G2c: the freeParticles lane)', () => {
  it('initializes once under StrictMode-style double effects and runs one loop', async () => {
    const { g, f, engine } = setup();
    const p1 = initEngine(engine, g.canvas);
    startEngine(engine);
    stopEngine(engine);
    const p2 = initEngine(engine, g.canvas);
    startEngine(engine);
    expect(p2).toBe(p1);
    await p1;
    expect(g.adapter.requestDevice).toHaveBeenCalledTimes(1);
    expect(engine.initCount).toBe(1);
    expect(f.pendingCount).toBe(1);
    expect(getStatusEngine(engine).state).toBe('running');
  });

  it('builds the lane (1M x 80 B pool) and draws every slot of it in the orbit view', async () => {
    const { g, f, engine, posts } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick();
    const sizes = g.device.createBuffer.mock.calls.map(([d]) => d.size);
    expect(sizes.filter((s) => s === PARTICLE_BYTES)).toHaveLength(1);
    expect(posts().length).toBe(1); // one lane step this frame
    expect(g.draws).toContain(1_000_000);
    expect(getStatsEngine(engine)).toMatchObject({ computeRevision: null, particleCount: 1e6 });
  });

  it('T406: one lane step per fixed step, in ONE submit per frame', async () => {
    const { g, f, engine, posts } = setup(0.008);
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick(); // first frame: one nominal step
    const p0 = posts().length;
    const s0 = g.device.queue.submit.mock.calls.length;
    for (let i = 0; i < 3; i++) f.tick();
    expect(posts().length - p0).toBe(6);
    expect(engine.dispatches).toBe(7);
    expect(g.device.queue.submit.mock.calls.length - s0).toBe(3);
  });

  it('setFreeParticlesPaused: no lane step and no draw of the particles; an apply still goes live; resume goes on (FU3: stage 3 open)', async () => {
    const { g, f, engine, posts } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick();
    const d0 = engine.dispatches;
    const p0 = posts().length;
    const drawn = () => g.draws.filter((n) => n === 1_000_000).length;
    const n0 = drawn();
    setFreeParticlesPausedEngine(engine, true);
    expect(isFreeParticlesPausedEngine(engine)).toBe(true);
    for (let i = 0; i < 3; i++) f.tick();
    expect(engine.dispatches).toBe(d0);
    expect(posts().length).toBe(p0);
    expect(drawn()).toBe(n0);
    expect(getStatsEngine(engine).frames).toBeGreaterThan(1);
    const applied = applyComputeEngine(engine, lane('/* vm_acceleration_module paused */'), 1);
    await flush();
    f.tick();
    expect((await applied).status).toBe('applied');
    expect(engine.dispatches).toBe(d0);
    setFreeParticlesPausedEngine(engine, false);
    f.tick();
    expect(engine.dispatches).toBeGreaterThan(d0);
    expect(drawn()).toBeGreaterThan(n0);
  });

  it('S1H: paused while another view draws: the stage-1 view does not run and its canvas is not asked for; frames count, an apply resolves on that frame; resumed it draws again', async () => {
    const { g, f, engine, live } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const other = g.context.getCurrentTexture() as unknown as GPUTexture;
    addViewRenderHost(engine.host, {
      name: 'game',
      canvasSize: () => ({ width: 320, height: 200 }),
      output: () => other,
      camera: () => null,
    });
    const output = vi.spyOn(engine.view, 'output');
    const ran = () => engine.host.lastViews.map((v) => v.name);
    f.tick();
    expect(ran()).toEqual(['stage1', 'game']);
    live()!.stats.reseeded = 2;
    output.mockClear();
    setFreeParticlesPausedEngine(engine, true);
    const frames = getStatsEngine(engine).frames;
    f.tick();
    f.tick();
    expect(ran()).toEqual(['game']);
    expect(output).not.toHaveBeenCalled();
    expect(getStatsEngine(engine)).toMatchObject({ frames: frames + 2, reseeds: 1 });
    const applying = applyComputeEngine(engine, lane('/* vm_acceleration_module hidden */'), 1);
    await flush();
    f.tick();
    expect(await applying).toMatchObject({ status: 'applied' });
    expect(ran()).toEqual(['game']);
    setFreeParticlesPausedEngine(engine, false);
    const drawn = g.draws.filter((n) => n === 1_000_000).length;
    f.tick();
    expect(ran()).toEqual(['stage1', 'game']);
    expect(output).toHaveBeenCalledTimes(1);
    expect(g.draws.filter((n) => n === 1_000_000).length).toBe(drawn + 1);
  });

  it('feeds the midi source into the draw Params uniform (midi[16] at float offset 12)', async () => {
    const { g, f, engine } = setup();
    await initEngine(engine, g.canvas);
    setMidiSourceEngine(engine, () => [0.5, ...Array<number>(15).fill(0)]);
    startEngine(engine);
    f.tick();
    const params = g.device.queue.writeBuffer.mock.calls
      .filter(([b]) => (b as GPUBuffer).label === 'params')
      .at(-1)![2] as Float32Array;
    expect(params[12]).toBe(0.5);
  });

  it('feeds midi and the render size into the lane: the acceleration module params (hostMidi*, hostResolution)', async () => {
    const { g, f, engine } = setup();
    await initEngine(engine, g.canvas);
    setMidiSourceEngine(engine, () =>
      Array.from({ length: 16 }, (_, i) => (i === 15 ? 0.75 : 0.25)),
    );
    startEngine(engine);
    f.tick();
    const lane = (engine.slots.compute as unknown as { live: { value: LaneGpu } }).live.value;
    const e = lane.effect;
    const acc = e.update[0]!;
    const v = (n: string) => e.paramValues[acc.slots[n]!];
    expect(v('hostMidi0_x')).toBe(0.25);
    expect(v('hostMidi3_w')).toBe(0.75);
    expect(v('hostAudio0_x')).toBe(0); // stage 1 never fed audio
    expect(v('hostResolution_x')).toBeGreaterThan(0);
    expect(v('hostResolution_y')).toBeGreaterThan(0);
  });

  it('an apply builds a lane on the SAME particle pool and swaps it in at the next frame', async () => {
    const { g, f, engine, live } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick();
    const before = live()!;
    const applying = applyComputeEngine(engine, lane(before.shaders.post), 1);
    await flush();
    expect(live()).toBe(before); // staged, not live yet
    f.tick();
    const r = await applying;
    expect(r.status).toBe('applied');
    expect(r.timings.firstFrameAt).not.toBeNull();
    expect(live()).not.toBe(before);
    expect(live()!.particles).toBe(before.particles);
    const sizes = g.device.createBuffer.mock.calls.map(([d]) => d.size);
    expect(sizes.filter((s) => s === PARTICLE_BYTES)).toHaveLength(1);
    expect(getStatsEngine(engine).computeRevision).toBe(1);
  });

  it('a kernel that does not compile: failed with the post messages, the live lane keeps running', async () => {
    const { g, f, engine, live } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const before = live();
    const r = await applyComputeEngine(engine, lane('BROKEN'), 1);
    expect(r.status).toBe('failed');
    expect(r.messages[0]).toMatchObject({ type: 'error', message: 'bad' });
    f.tick();
    expect(live()).toBe(before);
    expect(getStatsEngine(engine).computeRevision).toBeNull();
  });

  it('supersede: an older build is stale and never swapped in', async () => {
    const { g, f, engine, live } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const post = live()!.shaders.post;
    const open = g.gate(`${post}\n// one`);
    const old = applyComputeEngine(engine, lane(`${post}\n// one`), 1);
    supersedeEngine(engine, 'compute', 2);
    open();
    expect((await old).status).toBe('stale');
    f.tick();
    expect(getStatsEngine(engine).computeRevision).toBeNull();
    const a = applyComputeEngine(engine, lane(`${post}\n// two`), 3);
    const b = applyComputeEngine(engine, lane(`${post}\n// three`), 4);
    expect((await a).status).toBe('stale');
    await flush();
    f.tick();
    expect((await b).status).toBe('applied');
    expect(getStatsEngine(engine).computeRevision).toBe(4);
  });

  it('frame loop not running: the apply swaps immediately (no first frame)', async () => {
    const { g, engine, live } = setup();
    await initEngine(engine, g.canvas);
    const r = await applyComputeEngine(engine, lane(live()!.shaders.post), 1);
    expect(r.status).toBe('applied');
    expect(r.timings.firstFrameAt).toBeNull();
  });

  it('applies a render shader through the same path', async () => {
    const { g, f, engine } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const applying = applyRenderEngine(engine, '/* render 2 */', 1);
    await flush();
    f.tick();
    expect((await applying).status).toBe('applied');
    expect(getStatsEngine(engine).renderRevision).toBe(1);
  });

  it('device loss: recovering, then restored on the new device from the last-good lane', async () => {
    const { g, f, engine, live } = setup();
    const seen: EngineStatus[] = [];
    subscribeEngine(engine, (s) => seen.push(s));
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const good = `${live()!.shaders.post}\n// good`;
    const ok = applyComputeEngine(engine, lane(good), 1);
    await flush();
    f.tick();
    expect((await ok).status).toBe('applied');
    expect((await applyComputeEngine(engine, lane('BROKEN'), 2)).status).toBe('failed');
    g.lose('destroyed');
    await flush();
    await flush();
    expect(g.devices.length).toBe(2);
    expect(seen.map((s) => s.state)).toContain('recovering');
    expect(getStatusEngine(engine).state).toBe('running');
    expect(live()!.device).toBe(g.devices[1]);
    expect(live()!.shaders.post).toBe(good);
    expect(getStatsEngine(engine).computeRevision).toBe(1);
  });

  it.each(['after', 'before', 'failed'] as const)(
    'RA2: a loss during the first init: nothing of the lost device is installed (its build ended %s the restore)',
    async (when) => {
      const { g, f, engine, live } = setup();
      let end!: () => void;
      const old = new Promise<void>((r) => (end = r));
      const build = g.device.createComputePipelineAsync.getMockImplementation()!;
      g.device.createComputePipelineAsync.mockImplementation(async (d) => {
        await old;
        if (when === 'failed') throw new Error('device lost');
        return build(d);
      });
      const init = initEngine(engine, g.canvas);
      startEngine(engine);
      await flush();
      g.lose();
      if (when === 'before') end();
      await flush();
      await flush();
      end();
      await init;
      await flush();
      expect(g.devices).toHaveLength(2);
      expect(live()!.device).toBe(g.devices[1]);
      expect(engine.gpu!.device).toBe(g.devices[1]);
      expect(getStatusEngine(engine).state).toBe('running');
      f.tick();
      expect(g.draws).toContain(1_000_000);
      expect(g.device.queue.submit).not.toHaveBeenCalled();
      const applying = applyComputeEngine(engine, lane(live()!.shaders.post), 1);
      await flush();
      f.tick();
      expect((await applying).status).toBe('applied');
    },
  );

  it('R416: counts re-seed readbacks that grew (one warn) and resets the live lane', async () => {
    const { g, f, engine, live, log } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick();
    live()!.stats.reseeded = 3;
    f.tick();
    f.tick(); // no growth: no count
    live()!.stats.reseeded = 5;
    f.tick();
    expect(getStatsEngine(engine).reseeds).toBe(2);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(resetParticlesEngine(engine)).toBe(true);
    expect(live()!.resetPending).toBe(true);
  });

  it('dispose resolves pending applies and destroys the device', async () => {
    const { g, engine, live } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const applying = applyComputeEngine(engine, lane(live()!.shaders.post), 1);
    await flush();
    disposeEngine(engine);
    expect(await applying).toMatchObject({ status: 'disposed', deviceLost: null });
    expect(g.device.destroy).toHaveBeenCalled();
    expect(getStatusEngine(engine).state).toBe('disposed');
  });

  it('describes the recovering status', () => {
    expect(describeStatus({ state: 'recovering', reason: 'unknown', message: 'x' })).toMatch(
      /recover/i,
    );
  });
});
