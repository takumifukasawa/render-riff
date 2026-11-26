// WebGPU Engine (no React): device, canvas context, particle buffers, frame
// loop, and the "WGSL -> diagnostics -> pipeline -> swap at frame boundary" path.
// GPU objects live here only; React mounts a canvas and reads status (EngineView).
import {
  buildPipeline,
  type BuildTimings,
  type PipelineError,
  type ShaderMessage,
} from './build-pipeline';
import { ENGINE_LAYOUT, PARAMS_FLOATS, workgroupCount, writeParams } from './layout';
import { seedParticles } from './particles';
import { RevisionSlot, type SlotEntry } from './revision-slot';
import defaultRenderWgsl from './render.wgsl?raw';

// WebGPU flag values (spec constants), local so the module also loads in Node tests.
const BUFFER_UNIFORM = 0x40;
const BUFFER_STORAGE = 0x80;
const BUFFER_COPY_DST = 0x08;
const BUFFER_COPY_SRC = 0x04;
const BUFFER_MAP_READ = 0x01;
const MAP_MODE_READ = 0x1;
const STAGE_VERTEX = 0x1;
const STAGE_FRAGMENT = 0x2;
const STAGE_COMPUTE = 0x4;

/** Default WebGPU limit; larger particle buffers request the adapter's limit. */
const DEFAULT_MAX_STORAGE_BINDING = 128 * 1024 * 1024;
/** Clamp for deltaTime after a stall (seconds). */
const MAX_DELTA = 0.1;

export type EngineStatus =
  | { state: 'idle' }
  | { state: 'initializing' }
  | { state: 'ready' }
  | { state: 'running' }
  | { state: 'stopped' }
  | { state: 'error'; message: string }
  | { state: 'device-lost'; reason: string; message: string }
  | { state: 'disposed' };

export type ShaderKind = 'compute' | 'render';

export interface DeviceLost {
  reason: string;
  message: string;
}

/** User-facing text for a lost device (status line and the diagnostics panel). */
export function deviceLostText(lost: DeviceLost): string {
  return `GPU device lost: ${lost.reason}${lost.message ? ` (${lost.message})` : ''} — restart the app`;
}

/** Status line text (EngineView). */
export function describeStatus(s: EngineStatus): string {
  switch (s.state) {
    case 'error':
      return `error: ${s.message}`;
    case 'device-lost':
      return deviceLostText(s);
    default:
      return s.state;
  }
}

export interface ApplyTimings extends BuildTimings {
  /** `now()` right after submitting the first frame that used the new pipeline; else null. */
  firstFrameAt: number | null;
}

export interface ApplyResult {
  kind: ShaderKind;
  revision: number;
  /**
   * applied: swapped in at a frame boundary (or immediately, with
   * timings.firstFrameAt null, when the frame loop is not running). failed:
   * latest revision did not build, last good pipeline keeps running. stale: superseded by a newer
   * revision (diagnostics must be discarded by the caller). disposed: engine
   * disposed or device lost before the swap (`deviceLost` tells which).
   */
  status: 'applied' | 'failed' | 'stale' | 'disposed';
  /** getCompilationInfo() messages, unchanged (offset/length in UTF-16 units of the WGSL). */
  messages: ShaderMessage[];
  pipelineError: PipelineError | null;
  timings: ApplyTimings;
  /** Set when status is 'disposed' because the GPU device was lost (not on dispose()). */
  deviceLost: DeviceLost | null;
}

export interface EngineStats {
  fps: number;
  frames: number;
  /** null: the built-in initial pipeline. */
  computeRevision: number | null;
  renderRevision: number | null;
  particleCount: number;
  width: number;
  height: number;
}

export interface EngineOptions {
  /** WGSL for the initial compute pipeline; its PARTICLE_COUNT must equal `particleCount`. */
  initialComputeWgsl: string;
  /** Default ENGINE_LAYOUT.defaultParticleCount (1,000,000). */
  particleCount?: number;
  /** Seed for the initial particle state. */
  seed?: number;
  /** Fixed render shader (entry points vs / fs). */
  renderWgsl?: string;
  /** Defaults to navigator.gpu. */
  gpu?: GPU;
  requestFrame?: (cb: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
  now?: () => number;
  log?: Pick<Console, 'log' | 'warn' | 'error'>;
}

interface Gpu {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  particles: GPUBuffer;
  params: GPUBuffer;
  computeLayout: GPUPipelineLayout;
  renderLayout: GPUPipelineLayout;
  computeBindGroup: GPUBindGroup;
  renderBindGroup: GPUBindGroup;
}

type Waiter = (status: 'applied' | 'stale' | 'disposed', firstFrameAt: number | null) => void;

const NO_TIMINGS: ApplyTimings = {
  moduleMs: 0,
  compilationInfoMs: 0,
  pipelineMs: 0,
  firstFrameAt: null,
};

export class Engine {
  readonly particleCount: number;
  /** Number of real initializations (StrictMode double effects must keep this at 1). */
  initCount = 0;

  private readonly opts: EngineOptions;
  private readonly gpuApi: GPU | undefined;
  private readonly requestFrame: (cb: FrameRequestCallback) => number;
  private readonly cancelFrame: (handle: number) => void;
  private readonly now: () => number;
  private readonly log: Pick<Console, 'log' | 'warn' | 'error'>;

  private status: EngineStatus = { state: 'idle' };
  private readonly listeners = new Set<(s: EngineStatus) => void>();
  private initPromise: Promise<void> | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private gpu: Gpu | null = null;
  private dead = false; // disposed or device lost
  private lost: DeviceLost | null = null;

  private wantRunning = false;
  private frameHandle: number | null = null;
  private lastFrameAt: number | null = null;
  private simTime = 0;
  private readonly paramsData = new Float32Array(PARAMS_FLOATS);
  private midiSource: (() => ArrayLike<number>) | null = null;

  private readonly slots = {
    compute: new RevisionSlot<GPUComputePipeline>(),
    render: new RevisionSlot<GPURenderPipeline>(),
  };
  private readonly waiters = {
    compute: new Map<number, Waiter>(),
    render: new Map<number, Waiter>(),
  };

  private frames = 0;
  private fps = 0;
  private fpsWindowStart: number | null = null;
  private fpsWindowFrames = 0;

  /** Provide the 16 normalized MIDI slots read into the Params uniform every frame. */
  setMidiSource(source: (() => ArrayLike<number>) | null): void {
    this.midiSource = source;
  }

  constructor(opts: EngineOptions) {
    this.opts = opts;
    this.particleCount = opts.particleCount ?? ENGINE_LAYOUT.defaultParticleCount;
    if (
      !Number.isInteger(this.particleCount) ||
      this.particleCount < 1 ||
      this.particleCount > ENGINE_LAYOUT.maxParticleCount
    ) {
      throw new Error(`particleCount must be 1..=${ENGINE_LAYOUT.maxParticleCount}`);
    }
    this.gpuApi = 'gpu' in opts ? opts.gpu : globalThis.navigator?.gpu;
    this.requestFrame = opts.requestFrame ?? ((cb) => requestAnimationFrame(cb));
    this.cancelFrame = opts.cancelFrame ?? ((h) => cancelAnimationFrame(h));
    this.now = opts.now ?? (() => performance.now());
    this.log = opts.log ?? console;
  }

  /** The shared GPU device once initialised (null before init, after dispose / device loss). */
  getDevice(): GPUDevice | null {
    return this.dead ? null : (this.gpu?.device ?? null);
  }

  // --- lifecycle -----------------------------------------------------------

  /**
   * Idempotent: the first call creates the device and buffers; later calls with
   * the same canvas return the same promise. A different canvas is reconfigured
   * on the same device (particle state is kept).
   */
  init(canvas: HTMLCanvasElement): Promise<void> {
    if (this.status.state === 'disposed') return Promise.reject(new Error('engine disposed'));
    if (!this.initPromise) {
      this.canvas = canvas;
      this.initPromise = this.doInit(canvas).catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        this.log.error(`[engine] init failed: ${message}`);
        if (!this.dead) this.setStatus({ state: 'error', message });
        throw e;
      });
    } else if (canvas !== this.canvas) {
      this.canvas = canvas;
      this.initPromise = this.initPromise.then(() => {
        if (this.gpu)
          this.gpu.context = this.configureCanvas(canvas, this.gpu.device, this.gpu.format);
      });
    }
    return this.initPromise;
  }

  /** Start (or resume) the frame loop; safe to call repeatedly and before init resolves. */
  start(): void {
    this.wantRunning = true;
    this.ensureLoop();
  }

  stop(): void {
    this.wantRunning = false;
    if (this.frameHandle !== null) this.cancelFrame(this.frameHandle);
    this.frameHandle = null;
    this.lastFrameAt = null;
    if (this.gpu && !this.dead) {
      this.setStatus({ state: 'stopped' });
      // No frame boundary is coming: a staged apply goes live now (see swapWhileStopped).
      this.swapWhileStopped();
    }
  }

  dispose(): void {
    if (this.status.state === 'disposed') return;
    this.dead = true; // before stop(): pending applies resolve 'disposed', not swapped
    this.stop();
    this.resolveAllWaiters('disposed');
    this.slots.compute.clear();
    this.slots.render.clear();
    if (this.gpu) {
      this.gpu.particles.destroy();
      this.gpu.params.destroy();
      this.gpu.device.destroy();
      this.gpu = null;
    }
    this.setStatus({ state: 'disposed' });
  }

  getStatus(): EngineStatus {
    return this.status;
  }

  /** Returns an unsubscribe function (usable directly as a React effect cleanup). */
  subscribe(listener: (s: EngineStatus) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  getStats(): EngineStats {
    return {
      fps: this.fps,
      frames: this.frames,
      computeRevision: this.slots.compute.current?.revision ?? null,
      renderRevision: this.slots.render.current?.revision ?? null,
      particleCount: this.particleCount,
      width: this.canvas?.width ?? 0,
      height: this.canvas?.height ?? 0,
    };
  }

  /**
   * Read back the first `count` particles (raw floats, ENGINE_LAYOUT.particle
   * order). Verification/test use: proves particle state survives an apply.
   */
  async readParticles(count: number): Promise<Float32Array> {
    const gpu = this.gpu;
    if (!gpu || this.dead) throw new Error('engine not ready');
    const n = Math.max(1, Math.min(count, this.particleCount));
    const size = n * ENGINE_LAYOUT.particle.size;
    const staging = gpu.device.createBuffer({
      label: 'particles readback',
      size,
      usage: BUFFER_MAP_READ | BUFFER_COPY_DST,
    });
    const encoder = gpu.device.createCommandEncoder();
    encoder.copyBufferToBuffer(gpu.particles, 0, staging, 0, size);
    gpu.device.queue.submit([encoder.finish()]);
    await staging.mapAsync(MAP_MODE_READ);
    const out = new Float32Array(staging.getMappedRange().slice(0));
    staging.unmap();
    staging.destroy();
    return out;
  }

  // --- apply ---------------------------------------------------------------

  /** Build a compute pipeline from WGSL (entry point `main`) and swap it in at the next frame. */
  applyCompute(wgsl: string, revision: number): Promise<ApplyResult> {
    return this.apply('compute', wgsl, revision);
  }

  /** Same path for a render shader (entry points `vs` / `fs`). Not exposed in the stage-1 UI. */
  applyRender(wgsl: string, revision: number): Promise<ApplyResult> {
    return this.apply('render', wgsl, revision);
  }

  /**
   * A newer `revision` was issued upstream (call it before compiling, in issue
   * order). It becomes the latest for `kind` even if it never reaches
   * applyCompute/applyRender (e.g. it fails in Naga), so an older revision still
   * building is never swapped in; a staged one resolves as 'stale'.
   */
  supersede(kind: ShaderKind, revision: number): void {
    const { superseded, dropped } = this.slots[kind].supersede(revision);
    if (superseded && dropped?.revision != null)
      this.resolveWaiter(kind, dropped.revision, 'stale', null);
  }

  private async apply(kind: ShaderKind, code: string, revision: number): Promise<ApplyResult> {
    const result = (
      status: ApplyResult['status'],
      extra: Partial<Omit<ApplyResult, 'kind' | 'revision' | 'status' | 'deviceLost'>> = {},
    ): ApplyResult => ({
      kind,
      revision,
      status,
      messages: [],
      pipelineError: null,
      timings: { ...NO_TIMINGS },
      ...extra,
      // Read when the result is built (waiters resolve after onDeviceLost set it).
      deviceLost: status === 'disposed' ? this.lost : null,
    });
    if (this.dead) return result('disposed');
    if (!this.initPromise) {
      return result('failed', {
        pipelineError: { kind: 'pipeline', message: 'engine not initialized' },
      });
    }
    const slot = this.slots[kind];
    // Accept synchronously so call order defines "latest".
    const { accepted, dropped } = slot.accept(revision);
    if (!accepted) return result('stale');
    if (dropped?.revision != null) this.resolveWaiter(kind, dropped.revision, 'stale', null);

    try {
      await this.initPromise;
    } catch {
      return result('failed', {
        pipelineError: { kind: 'pipeline', message: 'engine failed to initialize' },
      });
    }
    const gpu = this.gpu;
    if (this.dead || !gpu) return result('disposed');

    const built =
      kind === 'compute'
        ? await buildPipeline(
            gpu.device,
            code,
            (m) => gpu.device.createComputePipelineAsync(this.computeDescriptor(gpu, m)),
            this.now,
          )
        : await buildPipeline(
            gpu.device,
            code,
            (m) => gpu.device.createRenderPipelineAsync(this.renderDescriptor(gpu, m)),
            this.now,
          );
    const fields = {
      messages: built.messages,
      pipelineError: built.ok ? null : built.pipelineError,
      timings: { ...built.timings, firstFrameAt: null },
    };
    if (this.dead) return result('disposed', fields);
    if (!slot.isLatest(revision)) return result('stale', fields);
    if (!built.ok) return result('failed', fields);

    return new Promise<ApplyResult>((resolve) => {
      this.waiters[kind].set(revision, (status, firstFrameAt) =>
        resolve(result(status, { ...fields, timings: { ...fields.timings, firstFrameAt } })),
      );
      // Typed per kind above; the slot for `kind` holds that pipeline type.
      (slot as RevisionSlot<unknown>).stage(revision, built.pipeline);
      if (this.frameHandle === null) this.swapWhileStopped();
    });
  }

  /**
   * The frame loop is not running (never started, or stop()ped), so no frame
   * boundary would ever resolve a staged apply. Swap now and resolve 'applied'
   * with firstFrameAt null: no frame is being encoded (frame() is synchronous),
   * and the next frame after start() uses the new pipeline. A loop that is
   * scheduled but paused by the browser (hidden window, rAF throttled) still
   * waits for its next frame.
   */
  private swapWhileStopped(): void {
    for (const kind of ['compute', 'render'] as const) {
      const entry = this.slots[kind].swap();
      if (entry?.revision != null) this.resolveWaiter(kind, entry.revision, 'applied', null);
    }
  }

  private resolveWaiter(
    kind: ShaderKind,
    revision: number,
    status: 'applied' | 'stale' | 'disposed',
    firstFrameAt: number | null,
  ): void {
    const w = this.waiters[kind].get(revision);
    if (!w) return;
    this.waiters[kind].delete(revision);
    w(status, firstFrameAt);
  }

  private resolveAllWaiters(status: 'stale' | 'disposed'): void {
    for (const kind of ['compute', 'render'] as const) {
      for (const rev of [...this.waiters[kind].keys()]) this.resolveWaiter(kind, rev, status, null);
    }
  }

  // --- init ----------------------------------------------------------------

  private async doInit(canvas: HTMLCanvasElement): Promise<void> {
    this.initCount++;
    this.log.log(`[engine] init #${this.initCount} (${this.particleCount} particles)`);
    this.setStatus({ state: 'initializing' });
    const api = this.gpuApi;
    if (!api) throw new Error('WebGPU unavailable (navigator.gpu missing)');
    const adapter = await api.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('WebGPU: no adapter');

    const particleBytes = this.particleCount * ENGINE_LAYOUT.particle.size;
    const requiredLimits: Record<string, number> = {};
    if (particleBytes > DEFAULT_MAX_STORAGE_BINDING && adapter.limits) {
      requiredLimits['maxStorageBufferBindingSize'] = adapter.limits.maxStorageBufferBindingSize;
      requiredLimits['maxBufferSize'] = adapter.limits.maxBufferSize;
    }
    // Optional: stage-3 VFX lanes time their compute passes with it (T304); absent = CPU fallback.
    const requiredFeatures: GPUFeatureName[] = adapter.features?.has('timestamp-query')
      ? ['timestamp-query']
      : [];
    const device = await adapter.requestDevice({ requiredLimits, requiredFeatures });
    if (this.dead) {
      device.destroy();
      return;
    }
    void device.lost.then((info) => this.onDeviceLost(info));
    device.addEventListener('uncapturederror', (e) => {
      this.log.error(
        `[engine] uncaptured WebGPU error: ${(e as GPUUncapturedErrorEvent).error.message}`,
      );
    });

    const format = api.getPreferredCanvasFormat();
    const context = this.configureCanvas(canvas, device, format);

    const particles = device.createBuffer({
      label: 'particles',
      size: particleBytes,
      // COPY_SRC: readParticles() (test/verification readback).
      usage: BUFFER_STORAGE | BUFFER_COPY_DST | BUFFER_COPY_SRC,
    });
    device.queue.writeBuffer(particles, 0, seedParticles(this.particleCount, this.opts.seed ?? 1));
    const params = device.createBuffer({
      label: 'params',
      size: ENGINE_LAYOUT.params.size,
      usage: BUFFER_UNIFORM | BUFFER_COPY_DST,
    });

    // Fixed explicit layouts: every compute (and render) pipeline is created
    // against these, so recompiles reuse the same bind groups and buffers.
    const pb = ENGINE_LAYOUT.particlesBinding;
    const ub = ENGINE_LAYOUT.paramsBinding;
    const computeBgl = device.createBindGroupLayout({
      label: 'compute bgl',
      entries: [
        { binding: pb, visibility: STAGE_COMPUTE, buffer: { type: 'storage' } },
        { binding: ub, visibility: STAGE_COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const renderBgl = device.createBindGroupLayout({
      label: 'render bgl',
      entries: [
        { binding: pb, visibility: STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: ub, visibility: STAGE_VERTEX | STAGE_FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const entries = [
      { binding: pb, resource: { buffer: particles } },
      { binding: ub, resource: { buffer: params } },
    ];
    const gpu: Gpu = {
      device,
      context,
      format,
      particles,
      params,
      computeLayout: device.createPipelineLayout({
        label: 'compute',
        bindGroupLayouts: [computeBgl],
      }),
      renderLayout: device.createPipelineLayout({ label: 'render', bindGroupLayouts: [renderBgl] }),
      computeBindGroup: device.createBindGroup({ label: 'compute', layout: computeBgl, entries }),
      renderBindGroup: device.createBindGroup({ label: 'render', layout: renderBgl, entries }),
    };

    const [compute, render] = await Promise.all([
      buildPipeline(
        device,
        this.opts.initialComputeWgsl,
        (m) => device.createComputePipelineAsync(this.computeDescriptor(gpu, m)),
        this.now,
      ),
      buildPipeline(
        device,
        this.opts.renderWgsl ?? defaultRenderWgsl,
        (m) => device.createRenderPipelineAsync(this.renderDescriptor(gpu, m)),
        this.now,
      ),
    ]);
    if (this.dead) return;
    if (!render.ok) {
      throw new Error(
        `render pipeline failed: ${JSON.stringify(render.messages)} ${render.pipelineError?.message ?? ''}`,
      );
    }
    this.slots.render.setInitial(render.pipeline);
    if (compute.ok) this.slots.compute.setInitial(compute.pipeline);
    else {
      // Keep going: particles are drawn but not simulated until an apply succeeds.
      this.log.error(
        '[engine] initial compute pipeline failed',
        compute.messages,
        compute.pipelineError,
      );
    }
    this.gpu = gpu;
    this.setStatus({ state: 'ready' });
    this.ensureLoop();
  }

  private configureCanvas(
    canvas: HTMLCanvasElement,
    device: GPUDevice,
    format: GPUTextureFormat,
  ): GPUCanvasContext {
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('WebGPU: canvas.getContext("webgpu") returned null');
    context.configure({ device, format, alphaMode: 'opaque' });
    return context;
  }

  private computeDescriptor(gpu: Gpu, module: GPUShaderModule): GPUComputePipelineDescriptor {
    return {
      label: 'particles compute',
      layout: gpu.computeLayout,
      compute: { module, entryPoint: 'main' },
    };
  }

  private renderDescriptor(gpu: Gpu, module: GPUShaderModule): GPURenderPipelineDescriptor {
    const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one', operation: 'add' };
    return {
      label: 'particles render',
      layout: gpu.renderLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: gpu.format, blend: { color: add, alpha: add } }],
      },
      primitive: { topology: 'point-list' },
    };
  }

  // No recovery: the engine stays dead and every apply resolves 'disposed' with
  // `deviceLost` (shown as "restart the app"). Re-creating the device, buffers
  // and pipelines is tracked in docs/tech-debt.md (GPU device-loss recovery).
  private onDeviceLost(info: GPUDeviceLostInfo): void {
    if (this.status.state === 'disposed') return; // device.destroy() from dispose()
    this.log.error(`[engine] device lost (${info.reason}): ${info.message}`);
    this.dead = true;
    this.lost = { reason: info.reason, message: info.message };
    this.wantRunning = false;
    if (this.frameHandle !== null) this.cancelFrame(this.frameHandle);
    this.frameHandle = null;
    this.resolveAllWaiters('disposed');
    this.gpu = null;
    this.setStatus({ state: 'device-lost', reason: info.reason, message: info.message });
  }

  // --- frame loop ----------------------------------------------------------

  private ensureLoop(): void {
    if (!this.wantRunning || this.dead || !this.gpu || this.frameHandle !== null) return;
    this.frameHandle = this.requestFrame(this.frame);
    this.setStatus({ state: 'running' });
  }

  private readonly frame = (): void => {
    this.frameHandle = null;
    const gpu = this.gpu;
    if (!this.wantRunning || this.dead || !gpu) return;
    this.frameHandle = this.requestFrame(this.frame);

    const t = this.now();
    const dt =
      this.lastFrameAt === null ? 1 / 60 : Math.min((t - this.lastFrameAt) / 1000, MAX_DELTA);
    this.lastFrameAt = t;
    this.simTime += dt;
    this.resizeCanvas();
    const canvas = this.canvas!;

    // Frame boundary: swap in staged latest revisions before encoding.
    const swapped: [ShaderKind, SlotEntry<unknown> | null][] = [
      ['compute', this.slots.compute.swap()],
      ['render', this.slots.render.swap()],
    ];

    writeParams(this.paramsData, {
      time: this.simTime,
      deltaTime: dt,
      width: canvas.width,
      height: canvas.height,
      midi: this.midiSource?.(),
    });
    gpu.device.queue.writeBuffer(gpu.params, 0, this.paramsData);

    const encoder = gpu.device.createCommandEncoder();
    const compute = this.slots.compute.current;
    if (compute) {
      const pass = encoder.beginComputePass();
      pass.setPipeline(compute.value);
      pass.setBindGroup(ENGINE_LAYOUT.bindGroup, gpu.computeBindGroup);
      pass.dispatchWorkgroups(workgroupCount(this.particleCount));
      pass.end();
    }
    const render = this.slots.render.current;
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    if (render) {
      pass.setPipeline(render.value);
      pass.setBindGroup(ENGINE_LAYOUT.bindGroup, gpu.renderBindGroup);
      pass.draw(this.particleCount);
    }
    pass.end();
    gpu.device.queue.submit([encoder.finish()]);

    const submittedAt = this.now();
    for (const [kind, entry] of swapped) {
      if (entry?.revision != null) this.resolveWaiter(kind, entry.revision, 'applied', submittedAt);
    }
    this.countFrame(submittedAt);
  };

  private resizeCanvas(): void {
    const c = this.canvas;
    if (!c) return;
    const dpr = globalThis.devicePixelRatio ?? 1;
    const w = Math.max(1, Math.floor(c.clientWidth * dpr));
    const h = Math.max(1, Math.floor(c.clientHeight * dpr));
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
  }

  private countFrame(t: number): void {
    this.frames++;
    if (this.fpsWindowStart === null) {
      this.fpsWindowStart = t;
      this.fpsWindowFrames = 0;
      return;
    }
    this.fpsWindowFrames++;
    const elapsed = t - this.fpsWindowStart;
    if (elapsed >= 500) {
      this.fps = (this.fpsWindowFrames * 1000) / elapsed;
      this.fpsWindowStart = t;
      this.fpsWindowFrames = 0;
    }
  }

  private setStatus(s: EngineStatus): void {
    const prev = this.status;
    if (prev.state === s.state && JSON.stringify(prev) === JSON.stringify(s)) return;
    this.status = s;
    for (const l of this.listeners) l(s);
  }
}

export type { ShaderMessage, PipelineError };
