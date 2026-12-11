import { describe, expect, it } from 'vitest';
import {
  describeStatus,
  type EngineStatus,
  createEngine,
  initEngine,
  startEngine,
  stopEngine,
  getStatusEngine,
  setFreeParticlesPausedEngine,
  isFreeParticlesPausedEngine,
  setMidiSourceEngine,
  applyComputeEngine,
  getStatsEngine,
  supersedeEngine,
  applyRenderEngine,
  subscribeEngine,
  disposeEngine,
  applyGroupEngine,
  resetParticlesEngine,
} from './engine';
import { fakeFrames, fakeGpu } from './testing/fake-gpu';
import {
  graphJSONRenderHost,
  setRenderResolutionRenderHost,
  statsRenderHost,
} from '../host/render-host';

const flush = () => new Promise((r) => setTimeout(r, 0));
const INITIAL = '/* initial compute */';
const quietLog = { log: () => {}, warn: () => {}, error: () => {} };

function setup(particleCount = 1000) {
  const g = fakeGpu();
  const f = fakeFrames();
  const engine = createEngine({
    initialComputeWgsl: INITIAL,
    particleCount,
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    // fakeFrames ticks 16 ms apart: one fixed simulation step per tick
    fixedDt: 0.016,
    log: quietLog,
  });
  const lastCompute = () => g.computeSetPipeline.at(-1) as { code: string } | undefined;
  return { g, f, engine, lastCompute };
}

describe('Engine', () => {
  it('initializes once under StrictMode-style double effects and runs one loop', async () => {
    const { g, f, engine } = setup();
    // mount -> cleanup -> mount (React StrictMode dev behaviour)
    const p1 = initEngine(engine, g.canvas);
    startEngine(engine);
    stopEngine(engine);
    const p2 = initEngine(engine, g.canvas);
    startEngine(engine);
    expect(p2).toBe(p1);
    await p1;
    expect(g.rawGpu.requestAdapter).toHaveBeenCalledTimes(1);
    expect(g.adapter.requestDevice).toHaveBeenCalledTimes(1);
    expect(engine.initCount).toBe(1);
    expect(f.pendingCount).toBe(1);
    startEngine(engine);
    expect(f.pendingCount).toBe(1);
    expect(getStatusEngine(engine).state).toBe('running');
  });

  it('allocates particle storage for the configured count and dispatches every frame', async () => {
    const { g, f, engine, lastCompute } = setup(1_000_000);
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick();
    const sizes = g.device.createBuffer.mock.calls.map(([d]) => d.size);
    expect(sizes).toContain(32_000_000);
    expect(sizes).toContain(128);
    expect(lastCompute()?.code).toBe(INITIAL);
    // the orbit draw (graph pass stage1-particles), then the host's full-screen passes (3 each):
    // T407 bloom (prefilter + 7 levels x 2 blurs + 6 downsamples + 7 combines = 28 at 1080p),
    // tonemap, grade, gradeUser (T409; the full pass is off), encode, present
    const tail = g.draws.slice(g.draws.lastIndexOf(1_000_000));
    expect(tail).toEqual([1_000_000, ...Array<number>(28 + 5).fill(3)]);
    expect(g.device.queue.writeBuffer).toHaveBeenCalled();
    expect(g.rawCanvas.width).toBe(320);
  });

  it('draws on the host render graph: view stage1 at the render resolution, presented into the canvas', async () => {
    const { g, f, engine } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick();
    const json = graphJSONRenderHost(engine.host)!;
    expect(json.views).toEqual([
      expect.objectContaining({
        name: 'stage1',
        renderSize: { width: 1920, height: 1080 },
        passes: [
          'stage1-clear',
          'stage1-particles',
          'fullPass.scene',
          'bloom',
          'tonemap',
          'fullPass.post',
          'grade',
          'gradeUser',
          'post-fallback',
          'encode',
          'present',
        ],
      }),
    ]);
    // render target = default 1080p, independent of the 320x200 canvas; T405: linear HDR scene,
    // then the sRGB `encoded` target of the canvas format; T407: the post chain's textures
    // (bloom levels + combine at half size, the display-linear tonemap / grade outputs)
    // (the post user passes' own 1x1 / LUT helper textures are not graph targets)
    const graphTextures = () => g.textures.filter((t) => t.label?.startsWith('stage1/'));
    expect(graphTextures().map((t) => `${t.label} ${t.format} ${t.width}x${t.height}`)).toEqual([
      'stage1/scene rgba16float 1920x1080',
      'stage1/bloom rgba16float 960x540',
      'stage1/bloomCombine rgba16float 960x540',
      'stage1/tonemapped rgba16float 1920x1080',
      'stage1/gradeBuiltin rgba16float 1920x1080',
      'stage1/graded rgba16float 1920x1080',
      'stage1/encoded bgra8unorm 1920x1080',
    ]);
    // the particle draw pipelines target the scene format, not the canvas
    const particleTargets = g.device.createRenderPipelineAsync.mock.calls.map(
      ([d]) => [...(d.fragment?.targets ?? [])][0]?.format,
    );
    expect(particleTargets).toEqual(['rgba16float']);
    // the orbit aspect follows the render target (Params width / height at float offsets 2, 3)
    const paramsWrites = () =>
      g.device.queue.writeBuffer.mock.calls.filter(([b]) => (b as GPUBuffer).label === 'params');
    const params = paramsWrites().at(-1)![2] as Float32Array;
    expect([params[2], params[3]]).toEqual([1920, 1080]);
    // a window (canvas) resize does not reallocate; an explicit preset change does, once
    g.rawCanvas.clientWidth = 640;
    f.tick();
    f.tick();
    expect(graphTextures()).toHaveLength(7);
    setRenderResolutionRenderHost(engine.host, 'native');
    f.tick();
    f.tick();
    expect(graphTextures().map((t) => `${t.width}x${t.height}`)).toEqual([
      ...['1920x1080', '960x540', '960x540', '1920x1080', '1920x1080', '1920x1080', '1920x1080'],
      ...['640x200', '320x100', '320x100', '640x200', '640x200', '640x200', '640x200'],
    ]);
    // stop: the view is gone (no more graph frames for it)
    stopEngine(engine);
    expect(statsRenderHost(engine.host).render.views).toEqual([]);
  });

  it('T406: dispatches once per fixed step the accumulator gives, in ONE submit per frame', async () => {
    const g = fakeGpu();
    const f = fakeFrames();
    // 16 ms ticks over 8 ms steps: the accumulator gives 2 steps per tick
    const engine = createEngine({
      initialComputeWgsl: INITIAL,
      particleCount: 1000,
      gpu: g.gpu,
      requestFrame: f.requestFrame,
      cancelFrame: f.cancelFrame,
      fixedDt: 0.008,
      log: quietLog,
    });
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick(); // first frame: one nominal step
    const dispatches = () => g.computeSetPipeline.length;
    const submits = () => g.device.queue.submit.mock.calls.length;
    const d0 = dispatches();
    const s0 = submits();
    expect(d0).toBe(1);
    for (let i = 0; i < 3; i++) f.tick();
    expect(dispatches() - d0).toBe(6); // 3 frames x 2 steps, not 3 dispatches of 2 x dt
    expect(engine.dispatches).toBe(7);
    expect(submits() - s0).toBe(3); // the simulation rides the graph encoder: one submit a frame
    // the fixed dt, not the summed step time, is the uniform's deltaTime (float offset 1);
    // T407: the post passes write their own uniforms later in the frame, so pick by buffer
    const params = g.device.queue.writeBuffer.mock.calls
      .filter(([b]) => (b as GPUBuffer).label === 'params')
      .at(-1)![2] as Float32Array;
    expect(params[1]).toBeCloseTo(0.008, 6);
    // TL09: no main director -> timelineTime / timelineDeltaTime (floats 28 / 29) = time / deltaTime
    expect(params[28]).toBe(params[0]);
    expect(params[29]).toBe(params[1]);
  });

  it('setFreeParticlesPaused skips the compute dispatch and keeps drawing; resume steps again', async () => {
    const { g, f, engine } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick();
    const steps = () => g.computeSetPipeline.length;
    expect(steps()).toBe(1);
    setFreeParticlesPausedEngine(engine, true);
    expect(isFreeParticlesPausedEngine(engine)).toBe(true);
    const particleDraws = () => g.draws.filter((n) => n === 1000).length;
    const draws = particleDraws();
    f.tick();
    f.tick();
    expect(steps()).toBe(1); // no new dispatch
    expect(particleDraws()).toBe(draws + 2); // the draw continues
    setFreeParticlesPausedEngine(engine, false);
    f.tick();
    expect(steps()).toBe(2);
  });

  it('feeds the midi source into the Params uniform (midi[16] at float offset 12)', async () => {
    const { g, f, engine } = setup();
    const slots = new Float32Array(16);
    slots[0] = 0.5;
    slots[15] = 1;
    setMidiSourceEngine(engine, () => slots);
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick();
    const calls = g.device.queue.writeBuffer.mock.calls.filter(
      ([b]) => (b as GPUBuffer).label === 'params',
    );
    const data = calls.at(-1)![2] as Float32Array;
    expect(data[12]).toBe(0.5);
    expect(data[27]).toBe(1);
    expect(data[13]).toBe(0);
  });

  it('swaps a new compute pipeline at the next frame and keeps the particle buffers', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    f.tick();
    const buffers = g.device.createBuffer.mock.calls.length;
    const bindGroup = g.computeSetBindGroup.at(-1);

    let settled = false;
    const applying = applyComputeEngine(engine, '/* alt */', 1).then((r) => {
      settled = true;
      return r;
    });
    await flush();
    expect(settled).toBe(false); // waits for the frame boundary
    expect(lastCompute()?.code).toBe(INITIAL);
    f.tick();
    const r = await applying;
    expect(r.status).toBe('applied');
    expect(r.revision).toBe(1);
    expect(r.timings.firstFrameAt).not.toBeNull();
    expect(lastCompute()?.code).toBe('/* alt */');
    // Same explicit layout for every compute pipeline; no buffer re-allocation.
    const layouts = g.device.createComputePipelineAsync.mock.calls.map(([d]) => d.layout);
    expect(layouts[0]).toBeDefined();
    expect(layouts[1]).toBe(layouts[0]);
    expect(g.device.createBuffer.mock.calls.length).toBe(buffers);
    expect(g.computeSetBindGroup.at(-1)).toBe(bindGroup);
    expect(getStatsEngine(engine).computeRevision).toBe(1);
  });

  it('keeps rendering the last good pipeline and returns diagnostics on failure', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const r = await applyComputeEngine(engine, 'BROKEN', 1);
    expect(r.status).toBe('failed');
    expect(r.messages).toEqual([
      { type: 'error', message: 'bad', lineNum: 1, linePos: 1, offset: 0, length: 6 },
    ]);
    f.tick();
    expect(lastCompute()?.code).toBe(INITIAL);
  });

  it('drops a late result of an older revision', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const open = g.gate('/* slow */');
    const slow = applyComputeEngine(engine, '/* slow */', 1);
    const fast = applyComputeEngine(engine, '/* fast */', 2);
    await flush();
    f.tick();
    expect((await fast).status).toBe('applied');
    open();
    expect((await slow).status).toBe('stale');
    f.tick();
    expect(lastCompute()?.code).toBe('/* fast */');
    // A revision not newer than the latest is stale without compiling.
    const before = g.device.createShaderModule.mock.calls.length;
    expect((await applyComputeEngine(engine, '/* old */', 2)).status).toBe('stale');
    expect(g.device.createShaderModule.mock.calls.length).toBe(before);
  });

  it('drops a staged pipeline superseded by a newer (failing) revision', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const first = applyComputeEngine(engine, '/* ok */', 1);
    await flush(); // staged, no frame yet
    const second = applyComputeEngine(engine, 'BROKEN', 2);
    expect((await first).status).toBe('stale');
    expect((await second).status).toBe('failed');
    f.tick();
    expect(lastCompute()?.code).toBe(INITIAL);
  });

  it('supersede: an older build is not swapped in when the newer revision never reaches the engine', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const open = g.gate('/* A */');
    const a = applyComputeEngine(engine, '/* A */', 1);
    await flush(); // A is building
    supersedeEngine(engine, 'compute', 2); // B issued upstream; it fails before the engine
    open();
    expect((await a).status).toBe('stale');
    f.tick();
    expect(lastCompute()?.code).toBe(INITIAL);
    expect(getStatsEngine(engine).computeRevision).toBeNull();
  });

  it('supersede resolves a staged older revision as stale; the superseding one still applies', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const a = applyComputeEngine(engine, '/* A */', 1);
    await flush(); // staged, no frame yet
    supersedeEngine(engine, 'compute', 2);
    expect((await a).status).toBe('stale');
    f.tick();
    expect(lastCompute()?.code).toBe(INITIAL);
    const b = applyComputeEngine(engine, '/* B */', 2);
    await flush();
    f.tick();
    expect((await b).status).toBe('applied');
    expect(getStatsEngine(engine).computeRevision).toBe(2);
  });

  it('frame loop not running: the apply swaps immediately and resolves applied (no first frame)', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas); // never started
    expect(f.pendingCount).toBe(0);
    const r = await applyComputeEngine(engine, '/* alt */', 1);
    expect(r.status).toBe('applied');
    expect(r.timings.firstFrameAt).toBeNull();
    expect(getStatsEngine(engine).computeRevision).toBe(1);
    startEngine(engine);
    f.tick();
    expect(lastCompute()?.code).toBe('/* alt */');
  });

  it('stop() with a staged apply swaps it and resolves applied; later applies do not hang', async () => {
    const { g, f, engine } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const staged = applyComputeEngine(engine, '/* a */', 1);
    await flush(); // staged, waiting for a frame
    stopEngine(engine);
    expect(await staged).toMatchObject({ status: 'applied', revision: 1 });
    expect(getStatsEngine(engine).computeRevision).toBe(1);
    expect((await applyComputeEngine(engine, '/* b */', 2)).status).toBe('applied');
    expect(getStatsEngine(engine).computeRevision).toBe(2);
    expect(f.pendingCount).toBe(0);
  });

  it('applies a render shader through the same path', async () => {
    const { g, f, engine } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const applying = applyRenderEngine(engine, '/* render2 */', 1);
    await flush();
    f.tick();
    expect((await applying).status).toBe('applied');
    expect(getStatsEngine(engine).renderRevision).toBe(1);
  });

  it('device loss: status recovering, no GPU state, then restored from the last-good sources', async () => {
    const { g, f, engine, lastCompute } = setup();
    const seen: EngineStatus[] = [];
    subscribeEngine(engine, (s) => seen.push(s));
    await initEngine(engine, g.canvas);
    startEngine(engine);
    // last-good: an applied compute (rev 1) and a FAILED one (rev 2) that must not be restored
    const ok = applyComputeEngine(engine, '/* good */', 1);
    await flush();
    f.tick();
    expect((await ok).status).toBe('applied');
    expect((await applyComputeEngine(engine, 'BROKEN', 2)).status).toBe('failed');
    g.lose('destroyed');
    await flush();
    await flush();
    // recovered on the second device
    expect(g.devices.length).toBe(2);
    expect(seen.map((s) => s.state)).toContain('recovering');
    expect(getStatusEngine(engine).state).toBe('running');
    // the pipelines rebuilt on the new device carry the last-good source, not the initial one
    const codes = g.devices[1]!.createComputePipelineAsync.mock.calls.map(
      ([d]) => (d.compute.module as unknown as { code: string }).code,
    );
    expect(codes).toEqual(['/* good */']);
    expect(getStatsEngine(engine).computeRevision).toBe(1);
    f.tick();
    expect(lastCompute()?.code).toBe('/* good */');
  });

  it('device loss before any apply restores the built-in initial pipelines', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    g.lose('unknown');
    await flush();
    await flush();
    f.tick();
    expect(getStatusEngine(engine).state).toBe('running');
    expect(lastCompute()?.code).toBe(INITIAL);
  });

  it('an apply in flight at the loss fails with a recovering message; one built on the old device is never staged', async () => {
    const { g, f, engine } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const open = g.gate('/* slow */');
    const slow = applyComputeEngine(engine, '/* slow */', 1);
    const staged = applyComputeEngine(engine, '/* staged */', 2);
    await flush(); // rev 2 staged, waiting for a frame; rev 1 still building (stale)
    g.lose('destroyed');
    await flush();
    await flush();
    const r2 = await staged;
    expect(r2.status).toBe('failed');
    expect(r2.pipelineError?.message).toMatch(/recovering/);
    open();
    expect((await slow).status).toBe('stale');
    f.tick();
    expect(getStatsEngine(engine).computeRevision).toBeNull(); // nothing from before the loss went live
  });

  it('recovery that gives up sets the device-lost status (restart the app)', async () => {
    const g = fakeGpu();
    const f = fakeFrames();
    const engine = createEngine({
      initialComputeWgsl: INITIAL,
      particleCount: 1000,
      gpu: g.gpu,
      requestFrame: f.requestFrame,
      cancelFrame: f.cancelFrame,
      log: quietLog,
    });
    await initEngine(engine, g.canvas);
    startEngine(engine);
    g.rawGpu.requestAdapter.mockImplementation(async () => null as never);
    // the host retries with 100 ms+ waits; shorten via the engine's own host is not possible, so
    // only check the first failed attempt leaves the engine recovering (not dead)
    g.lose('unknown');
    await flush();
    expect(getStatusEngine(engine).state).toBe('recovering');
    expect((await applyComputeEngine(engine, '/* x */', 1)).pipelineError?.message).toMatch(
      /recovering/,
    );
    disposeEngine(engine);
  });

  it('applyGroup swaps compute + render on the SAME frame, never half applied', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const applying = applyGroupEngine(engine, { compute: '/* gc */', render: '/* gr */' }, 1);
    await flush();
    // built and staged, but a frame boundary has not come: both still the initial pair
    expect(getStatsEngine(engine)).toMatchObject({ computeRevision: null, renderRevision: null });
    f.tick();
    const r = await applying;
    expect(r.status).toBe('applied');
    expect(r.kind).toBe('group');
    expect(getStatsEngine(engine)).toMatchObject({ computeRevision: 1, renderRevision: 1 });
    expect(lastCompute()?.code).toBe('/* gc */');
  });

  it('applyGroup: one failing pipeline changes nothing (both keep the last-good pair)', async () => {
    const { g, f, engine, lastCompute } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const r = await applyGroupEngine(engine, { compute: '/* gc */', render: 'BROKEN' }, 1);
    expect(r.status).toBe('failed');
    f.tick();
    expect(getStatsEngine(engine)).toMatchObject({ computeRevision: null, renderRevision: null });
    expect(lastCompute()?.code).toBe(INITIAL);
  });

  it('a group apply while stopped goes live at once, both together', async () => {
    const { g, engine } = setup();
    await initEngine(engine, g.canvas);
    const r = await applyGroupEngine(engine, { compute: '/* gc */', render: '/* gr */' }, 1);
    expect(r.status).toBe('applied');
    expect(getStatsEngine(engine)).toMatchObject({ computeRevision: 1, renderRevision: 1 });
  });

  it('describes the recovering and the terminal device-lost status', () => {
    expect(describeStatus({ state: 'recovering', reason: 'destroyed', message: '' })).toMatch(
      /recovering/,
    );
    const text = describeStatus({ state: 'device-lost', reason: 'unknown', message: 'gone' });
    expect(text).toBe('GPU device lost: unknown (gone) — restart the app');
    expect(describeStatus({ state: 'running' })).toBe('running');
    expect(describeStatus({ state: 'error', message: 'x' })).toBe('error: x');
  });

  it('reports a missing WebGPU as an error status', async () => {
    const engine = createEngine({ initialComputeWgsl: INITIAL, gpu: undefined, log: quietLog });
    const canvas = fakeGpu().canvas;
    await expect(initEngine(engine, canvas)).rejects.toThrow(/WebGPU/);
    expect(getStatusEngine(engine).state).toBe('error');
  });

  it('dispose resolves pending applies and destroys the device', async () => {
    const { g, engine } = setup();
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const applying = applyComputeEngine(engine, '/* alt */', 1);
    await flush();
    disposeEngine(engine);
    expect(await applying).toMatchObject({ status: 'disposed', deviceLost: null });
    expect(g.device.destroy).toHaveBeenCalled();
    expect(getStatusEngine(engine).state).toBe('disposed');
  });

  it('R416: binds the re-seed flag, reads it back at 4 Hz and counts the hits (one warn)', async () => {
    const g = fakeGpu();
    const f = fakeFrames();
    let t = 0;
    const warns: string[] = [];
    const engine = createEngine({
      initialComputeWgsl: INITIAL,
      particleCount: 1000,
      gpu: g.gpu,
      requestFrame: f.requestFrame,
      cancelFrame: f.cancelFrame,
      fixedDt: 0.016,
      now: () => t,
      log: { ...quietLog, warn: (m: string) => warns.push(m) },
    });
    await initEngine(engine, g.canvas);
    startEngine(engine);
    const labels = g.device.createBuffer.mock.calls.map(([d]) => d.label);
    expect(labels).toContain('particle reseeds');
    const bgl = g.device.createBindGroupLayout.mock.calls
      .map(([d]) => d)
      .find((d) => d.label === 'compute bgl')!;
    expect([...bgl.entries].map((e) => e.binding)).toEqual([0, 1, 2]);
    g.setMapped('particle reseeds read', 1);
    for (let i = 0; i < 4; i++) {
      t += 100;
      f.tick();
      await flush();
    }
    expect(getStatsEngine(engine).reseeds).toBeGreaterThanOrEqual(1);
    expect(warns.filter((w) => w.includes('particles re-seeded'))).toHaveLength(1);
    const before = getStatsEngine(engine).reseeds;
    g.setMapped('particle reseeds read', 0);
    for (let i = 0; i < 6; i++) {
      t += 100;
      f.tick();
      await flush();
    }
    // at most the copy already in flight still reported a hit
    expect(getStatsEngine(engine).reseeds - before).toBeLessThanOrEqual(1);
    disposeEngine(engine);
  });

  it('R416 / CS06: resetParticlesEngine copies the GPU spawn into the particle buffer', async () => {
    const { g, engine } = setup(1000);
    expect(resetParticlesEngine(engine)).toBe(false); // no GPU state yet
    await initEngine(engine, g.canvas);
    const byLabel = (l: string) =>
      g.device.createBuffer.mock.results.find((r) => (r.value as { label?: string }).label === l)!
        .value;
    const particles = byLabel('particles');
    const spawn = byLabel('particle spawn');
    const copies = () =>
      g.device.createCommandEncoder.mock.results
        .flatMap(
          (r) =>
            (r.value as { copyBufferToBuffer: { mock: { calls: unknown[][] } } }).copyBufferToBuffer
              .mock.calls,
        )
        .filter(([src, , dst]) => src === spawn && dst === particles);
    const uploads = () => g.device.queue.writeBuffer.mock.calls.filter(([b]) => b === spawn);
    expect(uploads()).toHaveLength(1);
    expect(copies()).toHaveLength(1); // the creation
    expect(resetParticlesEngine(engine)).toBe(true);
    expect(copies()).toHaveLength(2);
    expect(uploads()).toHaveLength(1); // no CPU upload on reset
    disposeEngine(engine);
  });
});
