import { describe, expect, it, vi } from 'vitest';
import { Engine, type EngineStatus } from './engine';

/** Minimal fake WebGPU: records calls, pipelines remember their shader code. */
function fakeGpu() {
  let lose: (info: GPUDeviceLostInfo) => void = () => {};
  const lost = new Promise<GPUDeviceLostInfo>((r) => (lose = r));
  const pipelineGate = new Map<string, Promise<void>>();
  const computeSetPipeline: unknown[] = [];
  const computeSetBindGroup: unknown[] = [];
  const draws: number[] = [];
  const device = {
    lost,
    queue: { writeBuffer: vi.fn(), submit: vi.fn() },
    addEventListener: vi.fn(),
    destroy: vi.fn(),
    createBuffer: vi.fn((d: GPUBufferDescriptor) => ({
      size: d.size,
      usage: d.usage,
      label: d.label,
      destroy: vi.fn(),
    })),
    createBindGroupLayout: vi.fn((d: GPUBindGroupLayoutDescriptor) => ({ kind: 'bgl', d })),
    createPipelineLayout: vi.fn((d: GPUPipelineLayoutDescriptor) => ({ kind: 'pl', d })),
    createBindGroup: vi.fn((d: GPUBindGroupDescriptor) => ({ kind: 'bg', d })),
    createShaderModule: vi.fn((d: GPUShaderModuleDescriptor) => ({
      code: d.code,
      getCompilationInfo: async () => ({
        messages: d.code.includes('BROKEN')
          ? [{ type: 'error', message: 'bad', lineNum: 1, linePos: 1, offset: 0, length: 6 }]
          : [],
      }),
    })),
    createComputePipelineAsync: vi.fn(async (d: GPUComputePipelineDescriptor) => {
      const code = (d.compute.module as unknown as { code: string }).code;
      await pipelineGate.get(code);
      return { kind: 'compute', code, layout: d.layout };
    }),
    createRenderPipelineAsync: vi.fn(async (d: GPURenderPipelineDescriptor) => ({
      kind: 'render',
      code: (d.vertex.module as unknown as { code: string }).code,
      layout: d.layout,
    })),
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
    createCommandEncoder: vi.fn(() => ({
      beginComputePass: () => ({
        setPipeline: (p: unknown) => computeSetPipeline.push(p),
        setBindGroup: (_i: number, g: unknown) => computeSetBindGroup.push(g),
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      }),
      beginRenderPass: () => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: (n: number) => draws.push(n),
        end: vi.fn(),
      }),
      finish: () => ({}),
    })),
  };
  const adapter = { requestDevice: vi.fn(async () => device) };
  const gpu = {
    requestAdapter: vi.fn(async () => adapter),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  };
  const context = {
    configure: vi.fn(),
    getCurrentTexture: () => ({ createView: () => ({}) }),
  };
  const canvas = {
    clientWidth: 320,
    clientHeight: 200,
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
  };
  return {
    gpu: gpu as unknown as GPU,
    rawGpu: gpu,
    device,
    adapter,
    context,
    canvas: canvas as unknown as HTMLCanvasElement,
    rawCanvas: canvas,
    lose: (reason: GPUDeviceLostReason = 'unknown') =>
      lose({ reason, message: 'gone' } as GPUDeviceLostInfo),
    /** Block pipeline creation for `code` until the returned function is called. */
    gate(code: string) {
      let open = () => {};
      pipelineGate.set(code, new Promise<void>((r) => (open = r)));
      return open;
    },
    computeSetPipeline,
    computeSetBindGroup,
    draws,
  };
}

/** Manual rAF: `tick()` runs the pending frame callbacks. */
function fakeFrames() {
  let next = 1;
  const pending = new Map<number, FrameRequestCallback>();
  let t = 0;
  return {
    requestFrame: (cb: FrameRequestCallback) => {
      const h = next++;
      pending.set(h, cb);
      return h;
    },
    cancelFrame: (h: number) => void pending.delete(h),
    get pendingCount() {
      return pending.size;
    },
    tick() {
      t += 16;
      const cbs = [...pending.values()];
      pending.clear();
      for (const cb of cbs) cb(t);
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const INITIAL = '/* initial compute */';
const quietLog = { log: () => {}, warn: () => {}, error: () => {} };

function setup(particleCount = 1000) {
  const g = fakeGpu();
  const f = fakeFrames();
  const engine = new Engine({
    initialComputeWgsl: INITIAL,
    particleCount,
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    log: quietLog,
  });
  const lastCompute = () => g.computeSetPipeline.at(-1) as { code: string } | undefined;
  return { g, f, engine, lastCompute };
}

describe('Engine', () => {
  it('initializes once under StrictMode-style double effects and runs one loop', async () => {
    const { g, f, engine } = setup();
    // mount -> cleanup -> mount (React StrictMode dev behaviour)
    const p1 = engine.init(g.canvas);
    engine.start();
    engine.stop();
    const p2 = engine.init(g.canvas);
    engine.start();
    expect(p2).toBe(p1);
    await p1;
    expect(g.rawGpu.requestAdapter).toHaveBeenCalledTimes(1);
    expect(g.adapter.requestDevice).toHaveBeenCalledTimes(1);
    expect(engine.initCount).toBe(1);
    expect(f.pendingCount).toBe(1);
    engine.start();
    expect(f.pendingCount).toBe(1);
    expect(engine.getStatus().state).toBe('running');
  });

  it('allocates particle storage for the configured count and dispatches every frame', async () => {
    const { g, f, engine, lastCompute } = setup(1_000_000);
    await engine.init(g.canvas);
    engine.start();
    f.tick();
    const sizes = g.device.createBuffer.mock.calls.map(([d]) => d.size);
    expect(sizes).toContain(32_000_000);
    expect(sizes).toContain(112);
    expect(lastCompute()?.code).toBe(INITIAL);
    expect(g.draws.at(-1)).toBe(1_000_000);
    expect(g.device.queue.writeBuffer).toHaveBeenCalled();
    expect(g.rawCanvas.width).toBe(320);
  });

  it('swaps a new compute pipeline at the next frame and keeps the particle buffers', async () => {
    const { g, f, engine, lastCompute } = setup();
    await engine.init(g.canvas);
    engine.start();
    f.tick();
    const buffers = g.device.createBuffer.mock.calls.length;
    const bindGroup = g.computeSetBindGroup.at(-1);

    let settled = false;
    const applying = engine.applyCompute('/* alt */', 1).then((r) => {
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
    expect(engine.getStats().computeRevision).toBe(1);
  });

  it('keeps rendering the last good pipeline and returns diagnostics on failure', async () => {
    const { g, f, engine, lastCompute } = setup();
    await engine.init(g.canvas);
    engine.start();
    const r = await engine.applyCompute('BROKEN', 1);
    expect(r.status).toBe('failed');
    expect(r.messages).toEqual([
      { type: 'error', message: 'bad', lineNum: 1, linePos: 1, offset: 0, length: 6 },
    ]);
    f.tick();
    expect(lastCompute()?.code).toBe(INITIAL);
  });

  it('drops a late result of an older revision', async () => {
    const { g, f, engine, lastCompute } = setup();
    await engine.init(g.canvas);
    engine.start();
    const open = g.gate('/* slow */');
    const slow = engine.applyCompute('/* slow */', 1);
    const fast = engine.applyCompute('/* fast */', 2);
    await flush();
    f.tick();
    expect((await fast).status).toBe('applied');
    open();
    expect((await slow).status).toBe('stale');
    f.tick();
    expect(lastCompute()?.code).toBe('/* fast */');
    // A revision not newer than the latest is stale without compiling.
    const before = g.device.createShaderModule.mock.calls.length;
    expect((await engine.applyCompute('/* old */', 2)).status).toBe('stale');
    expect(g.device.createShaderModule.mock.calls.length).toBe(before);
  });

  it('drops a staged pipeline superseded by a newer (failing) revision', async () => {
    const { g, f, engine, lastCompute } = setup();
    await engine.init(g.canvas);
    engine.start();
    const first = engine.applyCompute('/* ok */', 1);
    await flush(); // staged, no frame yet
    const second = engine.applyCompute('BROKEN', 2);
    expect((await first).status).toBe('stale');
    expect((await second).status).toBe('failed');
    f.tick();
    expect(lastCompute()?.code).toBe(INITIAL);
  });

  it('applies a render shader through the same path', async () => {
    const { g, f, engine } = setup();
    await engine.init(g.canvas);
    engine.start();
    const applying = engine.applyRender('/* render2 */', 1);
    await flush();
    f.tick();
    expect((await applying).status).toBe('applied');
    expect(engine.getStats().renderRevision).toBe(1);
  });

  it('surfaces device loss as a status and stops the loop', async () => {
    const { g, f, engine } = setup();
    const seen: EngineStatus[] = [];
    engine.subscribe((s) => seen.push(s));
    await engine.init(g.canvas);
    engine.start();
    g.lose('unknown');
    await flush();
    expect(engine.getStatus()).toEqual({
      state: 'device-lost',
      reason: 'unknown',
      message: 'gone',
    });
    expect(seen.at(-1)?.state).toBe('device-lost');
    f.tick();
    expect(f.pendingCount).toBe(0);
  });

  it('reports a missing WebGPU as an error status', async () => {
    const engine = new Engine({ initialComputeWgsl: INITIAL, gpu: undefined, log: quietLog });
    const canvas = fakeGpu().canvas;
    await expect(engine.init(canvas)).rejects.toThrow(/WebGPU/);
    expect(engine.getStatus().state).toBe('error');
  });

  it('dispose resolves pending applies and destroys the device', async () => {
    const { g, engine } = setup();
    await engine.init(g.canvas);
    engine.start();
    const applying = engine.applyCompute('/* alt */', 1);
    await flush();
    engine.dispose();
    expect((await applying).status).toBe('disposed');
    expect(g.device.destroy).toHaveBeenCalled();
    expect(engine.getStatus().state).toBe('disposed');
  });
});
