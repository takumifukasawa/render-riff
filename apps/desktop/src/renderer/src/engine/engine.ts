// WebGPU Engine (no React): the stage-1 owner of the free-particles lane (packages/vfx
// `FreeParticlesGpu`: particle buffer, layouts, seeding, shaders) and a CLIENT of the render host
// (host/render-host.ts, T403): the host owns the device and the one frame loop; the Engine owns
// its canvas context, the simulation stepping (fixed dt from the host's TimeAccumulator) and the
// "WGSL -> diagnostics -> pipeline -> swap at frame boundary" path. The particle system itself
// is the package's, shared with the stage-3 `FreeParticlesPass`.
//
// T404: the orbit DRAW is on the host's render graph (view `stage1`: `stage1-clear` +
// `stage1-particles`, then the host's letterboxed `present` into the canvas, at the render
// resolution). T406: the simulation is the compute node of `stage1-particles` (one dispatch per
// fixed step, in the graph frame's single encoder, before the views draw): the Engine no longer
// submits. Its host-client frame only swaps staged pipelines and writes the step uniform.
// T405: the orbit draw writes the linear rgba16float `scene` (its render pipelines are created for
// GRAPH_SCENE_FORMAT, not the canvas format); the host's `encode` makes it sRGB before `present`.
import {
  buildPipeline,
  createRevisionGroup,
  RevisionSlot,
  type BuildTimings,
  type PipelineError,
  type ShaderMessage,
  type SlotEntry,
  createRevisionSlot,
  clearRevisionSlot,
  revisionSlotCurrent,
  supersedeRevision,
  acceptRevision,
  isLatestRevision,
  stageRevision,
  setRevisionSlotInitial,
  replaceRevisionSlotLive,
} from '@render-riff/gpu-pass';
import {
  FREE_LAYOUT,
  freeParticleBytes,
  freeRenderWgsl,
  FreeParticlesGpu,
  disposeFreeParticlesGpu,
  readParticlesFreeParticlesGpu,
  computeDescriptorFreeParticlesGpu,
  renderDescriptorFreeParticlesGpu,
  createFreeParticlesGpu,
  encodeComputeFreeParticlesGpu,
  drawOrbitFreeParticlesGpu,
  writeParamsFreeParticlesGpu,
} from '@render-riff/vfx';
import { frameSteps, type GraphPass } from '@render-riff/render-graph';
import { clearPass } from '@render-riff/render-graph/standard';
import {
  GRAPH_SCENE,
  GRAPH_SCENE_FORMAT,
  RenderHost,
  type HostClient,
  type HostFrame,
  type HostView,
} from '../host/render-host';

/** The Engine's graph view (its canvas). */
export const STAGE1_VIEW = 'stage1';

export type { EngineStatus } from './status';
export { describeStatus, deviceLostText } from './status';
import type { EngineStatus } from './status';

export type ShaderKind = 'compute' | 'render';

export type { DeviceLost } from '../host/render-host';
import type { DeviceLost } from '../host/render-host';

export interface ApplyTimings extends BuildTimings {
  /** `now()` right after submitting the first frame that used the new pipeline; else null. */
  firstFrameAt: number | null;
}

export interface ApplyResult {
  /** `group`: a multi-pipeline edit (compute + render swapped together, `applyGroup`). */
  kind: ShaderKind | 'group';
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
  /** Default FREE_LAYOUT.defaultParticleCount (1,000,000). */
  particleCount?: number;
  /** Seed for the initial particle state. */
  seed?: number;
  /** Fixed render shader (entry points vs / fs). */
  renderWgsl?: string;
  /**
   * The render host (device + frame loop). Absent: the Engine creates and owns one from the
   * options below (tests); `dispose()` then disposes it (and destroys its device).
   */
  host?: RenderHost;
  /** Own host only: defaults to navigator.gpu. */
  gpu?: GPU;
  requestFrame?: (cb: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
  /** Own host only: fixed simulation step (s), default 1 / 120. */
  fixedDt?: number;
  now?: () => number;
  log?: Pick<Console, 'log' | 'warn' | 'error'>;
}

interface Gpu {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  /** The free-particles lane's GPU state (shared with the stage-3 pass). */
  free: FreeParticlesGpu;
}

type WaiterStatus = 'applied' | 'stale' | 'disposed' | 'failed';
type Waiter = (status: WaiterStatus, firstFrameAt: number | null, message?: string) => void;

const RECOVERING_MESSAGE = 'GPU device lost, recovering: apply again once the picture is back';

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
  /** The render host this Engine is a client of. */
  readonly host: RenderHost;
  private readonly ownsHost: boolean;
  private readonly now: () => number;
  private readonly log: Pick<Console, 'log' | 'warn' | 'error'>;

  private status: EngineStatus = { state: 'idle' };
  private readonly listeners = new Set<(s: EngineStatus) => void>();
  private initPromise: Promise<void> | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private gpu: Gpu | null = null;
  private dead = false; // disposed or device lost
  private lost: DeviceLost | null = null;
  /** Device loss in progress (the host is bringing up a new device); applies fail until restored. */
  private recovering = false;
  /** Bumps on every device loss: a build started on an older device must not be staged. */
  private epoch = 0;
  /** WGSL of the pipelines that last went live (restored on a new device, T410). */
  private readonly lastGood: { compute: string | null; render: string | null } = {
    compute: null,
    render: null,
  };
  /** WGSL of staged builds by `kind:revision`, promoted to `lastGood` when they swap in. */
  private readonly stagedCode = new Map<string, string>();

  private wantRunning = false;
  /** Registered with the host (the frame loop calls `client.frame`). */
  private attached = false;
  private midiSource: (() => ArrayLike<number>) | null = null;
  private freePaused = false;
  /** Pipelines swapped at a frame boundary, resolved after the graph submit. */
  private readonly pendingSwaps: [ShaderKind, SlotEntry<unknown> | null][] = [];
  /** Compute dispatches recorded since creation (one per fixed step; tests / stats). */
  dispatches = 0;

  private readonly slots = {
    compute: createRevisionSlot<GPUComputePipeline>(),
    render: createRevisionSlot<GPURenderPipeline>(),
  };
  /** Compute + render staged and swapped together (one edit that needs both, T410). */
  private readonly group = createRevisionGroup({
    compute: this.slots.compute,
    render: this.slots.render,
  });
  private readonly waiters = {
    compute: new Map<number, Waiter>(),
    render: new Map<number, Waiter>(),
  };

  /** Removers of the Engine's graph passes (added once at init) and of its view (while attached). */
  private removePasses: (() => void)[] = [];
  private removeView: (() => void) | null = null;
  private readonly view: HostView = {
    name: STAGE1_VIEW,
    canvasSize: () => ({ width: this.canvas?.width ?? 1, height: this.canvas?.height ?? 1 }),
    output: () => (this.gpu && !this.dead ? this.gpu.context.getCurrentTexture() : null),
    camera: () => null,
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
    this.particleCount = opts.particleCount ?? FREE_LAYOUT.defaultParticleCount;
    if (
      !Number.isInteger(this.particleCount) ||
      this.particleCount < 1 ||
      this.particleCount > FREE_LAYOUT.maxParticleCount
    ) {
      throw new Error(`particleCount must be 1..=${FREE_LAYOUT.maxParticleCount}`);
    }
    this.now = opts.now ?? (() => performance.now());
    this.log = opts.log ?? console;
    this.ownsHost = !opts.host;
    this.host =
      opts.host ??
      new RenderHost({
        ...('gpu' in opts ? { gpu: opts.gpu } : {}),
        ...(opts.requestFrame ? { requestFrame: opts.requestFrame } : {}),
        ...(opts.cancelFrame ? { cancelFrame: opts.cancelFrame } : {}),
        ...(opts.fixedDt ? { fixedDt: opts.fixedDt } : {}),
        now: this.now,
        log: this.log,
        storageBytes: freeParticleBytes(this.particleCount),
      });
  }

  /** The host client: simulation owner, so it runs before the views (order -10). */
  private readonly client: HostClient = { order: -10, frame: (f) => this.frame(f) };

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
        if (this.gpu) this.gpu.context = this.host.configureCanvas(canvas).context;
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
    this.detach();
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
    clearRevisionSlot(this.slots.compute);
    clearRevisionSlot(this.slots.render);
    for (const r of this.removePasses.splice(0)) r();
    if (this.gpu) {
      disposeFreeParticlesGpu(this.gpu.free);
      this.gpu = null;
    }
    // The device belongs to the host: destroyed only when this Engine created the host.
    if (this.ownsHost) this.host.dispose();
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
      computeRevision: revisionSlotCurrent(this.slots.compute)?.revision ?? null,
      renderRevision: revisionSlotCurrent(this.slots.render)?.revision ?? null,
      particleCount: this.particleCount,
      width: this.canvas?.width ?? 0,
      height: this.canvas?.height ?? 0,
    };
  }

  /**
   * Read back the first `count` particles (raw floats, FREE_LAYOUT.particle
   * order). Verification/test use: proves particle state survives an apply.
   */
  async readParticles(count: number): Promise<Float32Array> {
    const gpu = this.gpu;
    if (!gpu || this.dead) throw new Error('engine not ready');
    return readParticlesFreeParticlesGpu(gpu.free, count);
  }

  /**
   * Stop / resume stepping the particle simulation (the compute dispatch); the draw and every
   * other part of the frame keep running, the particles just hold still. The stage-3 free lane
   * asleep (Throttle <= 0.01 for 1 s) pauses it and the stage-3 view resumes it when it closes,
   * so stage 1 is unaffected whenever stage 3 is not open.
   */
  setFreeParticlesPaused(paused: boolean): void {
    this.freePaused = paused;
  }

  isFreeParticlesPaused(): boolean {
    return this.freePaused;
  }

  /**
   * The free-particles lane's GPU state (particle buffer, layouts, draw helpers) once initialised;
   * null before init / after dispose / device loss. The stage-3 `FreeParticlesPass` draws it.
   */
  getFreeParticles(): FreeParticlesGpu | null {
    return this.dead ? null : (this.gpu?.free ?? null);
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
    const { superseded, dropped } = supersedeRevision(
      this.slots[kind] as RevisionSlot<unknown>,
      revision,
    );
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
    if (this.recovering) {
      return result('failed', { pipelineError: { kind: 'pipeline', message: RECOVERING_MESSAGE } });
    }
    const slot = this.slots[kind] as RevisionSlot<unknown>;
    // Accept synchronously so call order defines "latest".
    const { accepted, dropped } = acceptRevision(slot, revision);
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
    if (this.dead) return result('disposed');
    if (!gpu || this.recovering) {
      return result('failed', { pipelineError: { kind: 'pipeline', message: RECOVERING_MESSAGE } });
    }
    const epoch = this.epoch;

    const built =
      kind === 'compute'
        ? await buildPipeline(
            gpu.device,
            code,
            (m) =>
              gpu.device.createComputePipelineAsync(computeDescriptorFreeParticlesGpu(gpu.free, m)),
            this.now,
          )
        : await buildPipeline(
            gpu.device,
            code,
            (m) =>
              gpu.device.createRenderPipelineAsync(renderDescriptorFreeParticlesGpu(gpu.free, m)),
            this.now,
          );
    const fields = {
      messages: built.messages,
      pipelineError: built.ok ? null : built.pipelineError,
      timings: { ...built.timings, firstFrameAt: null },
    };
    if (this.dead) return result('disposed', fields);
    if (!isLatestRevision(slot, revision)) return result('stale', fields);
    // Built on a device that was lost meanwhile: never stage it on the new one.
    if (this.epoch !== epoch) {
      return result('failed', {
        ...fields,
        pipelineError: { kind: 'pipeline', message: RECOVERING_MESSAGE },
      });
    }
    if (!built.ok) return result('failed', fields);

    return new Promise<ApplyResult>((resolve) => {
      this.waiters[kind].set(revision, (status, firstFrameAt, message) =>
        resolve(
          status === 'failed'
            ? result('failed', {
                ...fields,
                pipelineError: { kind: 'pipeline', message: message ?? RECOVERING_MESSAGE },
              })
            : result(status, { ...fields, timings: { ...fields.timings, firstFrameAt } }),
        ),
      );
      this.stagedCode.set(`${kind}:${revision}`, code);
      // Typed per kind above; the slot for `kind` holds that pipeline type.
      stageRevision(slot, revision, built.pipeline);
      if (!this.attached) this.swapWhileStopped();
    });
  }

  /**
   * One edit that needs BOTH pipelines (compute step + the render shader that draws its output):
   * both are built, then staged and swapped together at one frame boundary (decision 0011 #15:
   * never half applied). If either fails to build nothing changes and the last-good pair keeps
   * running. Revisions are shared with the single-kind applies (the newest accept wins per slot).
   */
  async applyGroup(
    code: { compute: string; render: string },
    revision: number,
  ): Promise<ApplyResult> {
    const result = (
      status: ApplyResult['status'],
      extra: Partial<Omit<ApplyResult, 'kind' | 'revision' | 'status' | 'deviceLost'>> = {},
    ): ApplyResult => ({
      kind: 'group',
      revision,
      status,
      messages: [],
      pipelineError: null,
      timings: { ...NO_TIMINGS },
      ...extra,
      deviceLost: status === 'disposed' ? this.lost : null,
    });
    const failed = (message: string) =>
      result('failed', { pipelineError: { kind: 'pipeline', message } });
    if (this.dead) return result('disposed');
    if (!this.initPromise) return failed('engine not initialized');
    if (this.recovering) return failed(RECOVERING_MESSAGE);
    const { accepted, dropped } = this.group.accept(revision);
    if (!accepted) return result('stale');
    for (const kind of ['compute', 'render'] as const) {
      const d = dropped[kind];
      if (d?.revision != null) this.resolveWaiter(kind, d.revision, 'stale', null);
    }
    try {
      await this.initPromise;
    } catch {
      return failed('engine failed to initialize');
    }
    const gpu = this.gpu;
    if (this.dead) return result('disposed');
    if (!gpu || this.recovering) return failed(RECOVERING_MESSAGE);
    const epoch = this.epoch;
    const [compute, render] = await Promise.all([
      buildPipeline(
        gpu.device,
        code.compute,
        (m) =>
          gpu.device.createComputePipelineAsync(computeDescriptorFreeParticlesGpu(gpu.free, m)),
        this.now,
      ),
      buildPipeline(
        gpu.device,
        code.render,
        (m) => gpu.device.createRenderPipelineAsync(renderDescriptorFreeParticlesGpu(gpu.free, m)),
        this.now,
      ),
    ]);
    const bad = !compute.ok ? compute : !render.ok ? render : null;
    const fields = {
      messages: [...compute.messages, ...render.messages],
      pipelineError: bad && !bad.ok ? bad.pipelineError : null,
      timings: { ...compute.timings, firstFrameAt: null },
    };
    if (this.dead) return result('disposed', fields);
    if (!this.group.isLatest(revision)) return result('stale', fields);
    if (this.epoch !== epoch) return failed(RECOVERING_MESSAGE);
    if (bad || !compute.ok || !render.ok) return result('failed', fields);

    return new Promise<ApplyResult>((resolve) => {
      // The compute waiter stands for the group; the render key resolves with it (no waiter).
      this.waiters.compute.set(revision, (status, firstFrameAt, message) =>
        resolve(
          status === 'failed'
            ? failed(message ?? RECOVERING_MESSAGE)
            : result(status, { ...fields, timings: { ...fields.timings, firstFrameAt } }),
        ),
      );
      this.stagedCode.set(`compute:${revision}`, code.compute);
      this.stagedCode.set(`render:${revision}`, code.render);
      this.group.stageAll(revision, { compute: compute.pipeline, render: render.pipeline });
      if (!this.attached) this.swapWhileStopped();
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
    const swapped = this.group.swapAll();
    this.commitSwaps(swapped);
    for (const kind of ['compute', 'render'] as const) {
      const entry = swapped[kind];
      if (entry?.revision != null) this.resolveWaiter(kind, entry.revision, 'applied', null);
    }
  }

  /** Remember the source of every pipeline that just went live (device recovery rebuilds them). */
  private commitSwaps(swapped: Partial<Record<ShaderKind, SlotEntry<unknown>>>): void {
    for (const kind of ['compute', 'render'] as const) {
      const rev = swapped[kind]?.revision;
      if (rev == null) continue;
      const code = this.stagedCode.get(`${kind}:${rev}`);
      if (code !== undefined) this.lastGood[kind] = code;
      for (const key of [...this.stagedCode.keys()]) {
        if (key.startsWith(`${kind}:`) && Number(key.slice(kind.length + 1)) <= rev)
          this.stagedCode.delete(key);
      }
    }
  }

  private resolveWaiter(
    kind: ShaderKind,
    revision: number,
    status: WaiterStatus,
    firstFrameAt: number | null,
    message?: string,
  ): void {
    const w = this.waiters[kind].get(revision);
    if (!w) return;
    this.waiters[kind].delete(revision);
    w(status, firstFrameAt, message);
  }

  private resolveAllWaiters(status: 'stale' | 'disposed' | 'failed', message?: string): void {
    for (const kind of ['compute', 'render'] as const) {
      for (const rev of [...this.waiters[kind].keys()])
        this.resolveWaiter(kind, rev, status, null, message);
    }
  }

  // --- init ----------------------------------------------------------------

  private async doInit(canvas: HTMLCanvasElement): Promise<void> {
    this.initCount++;
    this.log.log(`[engine] init #${this.initCount} (${this.particleCount} particles)`);
    this.setStatus({ state: 'initializing' });
    const device = await this.host.acquireDevice();
    if (this.dead) return;
    const lost = this.host.lost;
    if (lost) {
      this.onDeviceLost(lost);
      return;
    }
    this.host.onDeviceLost((l) => this.onDeviceLost(l));
    // Before the views that draw the particles (stage-3 passes restore at order 0).
    this.host.onDeviceRestored((d) => this.restore(d), -10);
    this.host.onRecoveryFailed((l) => {
      if (this.dead) return;
      this.dead = true;
      this.setStatus({ state: 'device-lost', reason: l.reason, message: l.message });
    });
    const { context, format } = this.host.configureCanvas(canvas);

    const free = createFreeParticlesGpu(device, {
      count: this.particleCount,
      seed: this.opts.seed ?? 1,
      format: GRAPH_SCENE_FORMAT,
    });
    const gpu: Gpu = { device, context, format, free };

    const [compute, render] = await Promise.all([
      buildPipeline(
        device,
        this.opts.initialComputeWgsl,
        (m) => device.createComputePipelineAsync(computeDescriptorFreeParticlesGpu(free, m)),
        this.now,
      ),
      buildPipeline(
        device,
        this.opts.renderWgsl ?? freeRenderWgsl('orbit'),
        (m) => device.createRenderPipelineAsync(renderDescriptorFreeParticlesGpu(free, m)),
        this.now,
      ),
    ]);
    if (this.dead) return;
    if (!render.ok) {
      throw new Error(
        `render pipeline failed: ${JSON.stringify(render.messages)} ${render.pipelineError?.message ?? ''}`,
      );
    }
    setRevisionSlotInitial(this.slots.render, render.pipeline);
    if (compute.ok) setRevisionSlotInitial(this.slots.compute, compute.pipeline);
    else {
      // Keep going: particles are drawn but not simulated until an apply succeeds.
      this.log.error(
        '[engine] initial compute pipeline failed',
        compute.messages,
        compute.pipelineError,
      );
    }
    this.gpu = gpu;
    this.addGraphPasses();
    this.setStatus({ state: 'ready' });
    this.ensureLoop();
  }

  /** The stage-1 view's passes: clear to black, then the orbit draw of the particles. */
  private addGraphPasses(): void {
    const draw: GraphPass = {
      name: 'stage1-particles',
      queue: 'transparent',
      views: [STAGE1_VIEW],
      writes: [GRAPH_SCENE],
      // true per-step dispatches: frame.steps of them, each with the fixed dt (uniform below)
      compute: (encoder, frame) => {
        const gpu = this.gpu;
        const compute = revisionSlotCurrent(this.slots.compute);
        if (!gpu || !compute || this.freePaused) return;
        const { steps } = frameSteps(frame);
        for (let i = 0; i < steps; i++)
          encodeComputeFreeParticlesGpu(gpu.free, encoder, compute.value);
        this.dispatches += steps;
      },
      // the graph frame was submitted: staged applies are live, count the frame
      afterSubmit: () => this.afterGraphSubmit(),
      encode: (encoder, ctx) => {
        const gpu = this.gpu;
        const render = revisionSlotCurrent(this.slots.render);
        if (!gpu || !render) return;
        const pass = encoder.beginRenderPass({
          label: 'stage1 particles',
          colorAttachments: [
            { view: ctx.resources.texture(GRAPH_SCENE).mip(0), loadOp: 'load', storeOp: 'store' },
          ],
        });
        drawOrbitFreeParticlesGpu(gpu.free, pass, render.value);
        pass.end();
      },
    };
    this.removePasses = [
      this.host.addPass(
        clearPass({
          name: 'stage1-clear',
          color: GRAPH_SCENE,
          clearColor: { r: 0, g: 0, b: 0, a: 1 },
          views: [STAGE1_VIEW],
        }),
      ),
      this.host.addPass(draw),
    ];
  }

  /**
   * The device is gone (T410, decision 0011 #15): the host brings up a new one and calls
   * `restore`. Until then there is no GPU state (`gpu` null: the view draws nothing, applies fail
   * with a short "recovering" message). The slots (revisions, last-good sources) are kept.
   */
  private onDeviceLost(info: DeviceLost): void {
    if (this.status.state === 'disposed' || this.dead) return;
    this.log.error(`[engine] device lost (${info.reason}): ${info.message}; recovering`);
    this.lost = { reason: info.reason, message: info.message };
    this.recovering = true;
    this.epoch++;
    this.gpu = null;
    this.resolveAllWaiters('failed', RECOVERING_MESSAGE);
    this.setStatus({ state: 'recovering', reason: info.reason, message: info.message });
  }

  /**
   * Host restore handler: rebuild the engine's GPU state on the new device from the last-good
   * sources (the pipelines that last went live, else the built-in initial ones). Particle state is
   * re-seeded (the buffer died with the device); params / MIDI / revisions are untouched.
   */
  private async restore(device: GPUDevice): Promise<void> {
    if (this.dead || !this.canvas || !this.initPromise) return;
    const { context, format } = this.host.configureCanvas(this.canvas);
    const free = createFreeParticlesGpu(device, {
      count: this.particleCount,
      seed: this.opts.seed ?? 1,
      format: GRAPH_SCENE_FORMAT,
    });
    const [compute, render] = await Promise.all([
      buildPipeline(
        device,
        this.lastGood.compute ?? this.opts.initialComputeWgsl,
        (m) => device.createComputePipelineAsync(computeDescriptorFreeParticlesGpu(free, m)),
        this.now,
      ),
      buildPipeline(
        device,
        this.lastGood.render ?? this.opts.renderWgsl ?? freeRenderWgsl('orbit'),
        (m) => device.createRenderPipelineAsync(renderDescriptorFreeParticlesGpu(free, m)),
        this.now,
      ),
    ]);
    if (this.dead) return;
    if (!render.ok) {
      throw new Error(
        `render pipeline failed on the new device: ${JSON.stringify(render.messages)} ${render.pipelineError?.message ?? ''}`,
      );
    }
    replaceRevisionSlotLive(this.slots.render, render.pipeline);
    if (compute.ok) replaceRevisionSlotLive(this.slots.compute, compute.pipeline);
    else this.log.error('[engine] compute pipeline failed on the new device', compute.messages);
    this.gpu = { device, context, format, free };
    this.lost = null;
    this.recovering = false;
    this.setStatus(this.attached ? { state: 'running' } : { state: 'ready' });
    this.log.log('[engine] restored on the new device');
  }

  // --- frame (host client) -------------------------------------------------

  private ensureLoop(): void {
    if (!this.wantRunning || this.dead || !this.gpu || this.attached) return;
    this.attached = true;
    this.host.addClient(this.client);
    this.removeView = this.host.addView(this.view);
    this.setStatus({ state: 'running' });
  }

  private detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.host.removeClient(this.client);
    this.removeView?.();
    this.removeView = null;
  }

  /**
   * One host frame (before the graph frame): swap staged pipelines (frame boundary) and write the
   * step uniform (fixed dt; shader `time` = real elapsed time, the host clock). The graph then
   * dispatches the simulation once per fixed step and draws the orbit view, in one submit.
   */
  private frame(f: HostFrame): void {
    const gpu = this.gpu;
    if (!this.wantRunning || this.dead || !gpu) return;
    this.resizeCanvas();
    const canvas = this.canvas!;

    // Frame boundary: swap in staged latest revisions before encoding.
    const swapped = this.group.swapAll();
    this.commitSwaps(swapped);

    // The orbit projection's aspect = the render target's (render resolution, not the canvas).
    const size = this.host.viewRenderSize({ width: canvas.width, height: canvas.height });
    writeParamsFreeParticlesGpu(gpu.free, {
      time: f.time,
      deltaTime: f.fixedDt,
      width: size.width,
      height: size.height,
      midi: this.midiSource?.(),
    });

    // The compute dispatches and the submit are the graph's (`stage1-particles.compute`, T406);
    // applies resolve in its afterSubmit.
    for (const kind of ['compute', 'render'] as const)
      this.pendingSwaps.push([kind, swapped[kind] ?? null]);
  }

  /** After the graph frame's submit: resolve the applies swapped in at its boundary, count it. */
  private afterGraphSubmit(): void {
    const submittedAt = this.now();
    for (const [kind, entry] of this.pendingSwaps.splice(0)) {
      if (entry?.revision != null) this.resolveWaiter(kind, entry.revision, 'applied', submittedAt);
    }
    this.countFrame(submittedAt);
  }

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
