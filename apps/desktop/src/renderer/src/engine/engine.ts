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
  type RevisionGroup,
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
  timelineClockOf,
} from '@render-riff/gpu-pass';
import {
  FREE_LAYOUT,
  freeParticleBytes,
  freeRenderWgsl,
  FreeParticlesGpu,
  disposeFreeParticlesGpu,
  readParticlesFreeParticlesGpu,
  resetFreeParticlesGpu,
  encodeReseedReadFreeParticlesGpu,
  afterSubmitReseedFreeParticlesGpu,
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
  createRenderHost,
  configureCanvasRenderHost,
  disposeRenderHost,
  acquireDeviceRenderHost,
  lostRenderHost,
  onDeviceLostRenderHost,
  onDeviceRestoredRenderHost,
  onRecoveryFailedRenderHost,
  addPassRenderHost,
  addClientRenderHost,
  addViewRenderHost,
  removeClientRenderHost,
  viewRenderSizeRenderHost,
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
  /** R416: re-seed readbacks that found re-seeded particles (Engine.reseeds). */
  reseeds: number;
}

export interface EngineOptions {
  /** WGSL for the initial compute pipeline; its PARTICLE_COUNT must equal `particleCount`. */
  initialComputeWgsl: string;
  /** Default FREE_LAYOUT.defaultParticleCount (1,000,000). */
  particleCount?: number;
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

/** R416: how often the re-seed flag is read back. */
const RESEED_READ_MS = 250;

const RECOVERING_MESSAGE = 'GPU device lost, recovering: apply again once the picture is back';

const NO_TIMINGS: ApplyTimings = {
  moduleMs: 0,
  compilationInfoMs: 0,
  pipelineMs: 0,
  firstFrameAt: null,
};
export type Engine = {
  readonly particleCount: number;
  /** Number of real initializations (StrictMode double effects must keep this at 1). */
  initCount: number;
  readonly opts: EngineOptions;
  /** The render host this Engine is a client of. */
  host: RenderHost;
  ownsHost: boolean;
  now: () => number;
  log: Pick<Console, 'log' | 'warn' | 'error'>;
  status: EngineStatus;
  readonly listeners: Set<(s: EngineStatus) => void>;
  initPromise: Promise<void> | null;
  canvas: HTMLCanvasElement | null;
  gpu: Gpu | null;
  dead: boolean;
  // disposed or device lost
  lost: DeviceLost | null;
  /** Device loss in progress (the host is bringing up a new device); applies fail until restored. */
  recovering: boolean;
  /** Bumps on every device loss: a build started on an older device must not be staged. */
  epoch: number;
  /** WGSL of the pipelines that last went live (restored on a new device, T410). */
  readonly lastGood: { compute: string | null; render: string | null };
  /** WGSL of staged builds by `kind:revision`, promoted to `lastGood` when they swap in. */
  readonly stagedCode: Map<string, string>;
  wantRunning: boolean;
  /** Registered with the host (the frame loop calls `client.frame`). */
  attached: boolean;
  midiSource: (() => ArrayLike<number>) | null;
  freePaused: boolean;
  /** Pipelines swapped at a frame boundary, resolved after the graph submit. */
  readonly pendingSwaps: [ShaderKind, SlotEntry<unknown> | null][];
  /** Compute dispatches recorded since creation (one per fixed step; tests / stats). */
  dispatches: number;
  /**
   * R416: re-seed flag readbacks (4 Hz) that found re-seeded particles (the template re-seeds a
   * particle that went non-finite / beyond the bound), cumulative over devices. HUD `reseeds`.
   */
  reseeds: number;
  /** R416: when the last re-seed flag copy was encoded (ms, `now()`). */
  reseedReadAt: number;
  readonly slots: {
    compute: RevisionSlot<GPUComputePipeline>;
    render: RevisionSlot<GPURenderPipeline>;
  };
  /** Compute + render staged and swapped together (one edit that needs both, T410). */
  group: RevisionGroup<'compute' | 'render'>;
  readonly waiters: { compute: Map<number, Waiter>; render: Map<number, Waiter> };
  /** Removers of the Engine's graph passes (added once at init) and of its view (while attached). */
  removePasses: (() => void)[];
  removeView: (() => void) | null;
  readonly view: HostView;
  frames: number;
  fps: number;
  fpsWindowStart: number | null;
  fpsWindowFrames: number;
  /** The host client: simulation owner, so it runs before the views (order -10). */
  readonly client: HostClient;
};

export function createEngine(opts: EngineOptions): Engine {
  const particleCount = opts.particleCount ?? FREE_LAYOUT.defaultParticleCount;
  if (
    !Number.isInteger(particleCount) ||
    particleCount < 1 ||
    particleCount > FREE_LAYOUT.maxParticleCount
  ) {
    throw new Error(`particleCount must be 1..=${FREE_LAYOUT.maxParticleCount}`);
  }
  const now = opts.now ?? (() => performance.now());
  const log = opts.log ?? console;
  const slots = {
    compute: createRevisionSlot<GPUComputePipeline>(),
    render: createRevisionSlot<GPURenderPipeline>(),
  };
  const self: Engine = {
    particleCount,
    initCount: 0,
    opts,
    now,
    log,
    ownsHost: !opts.host,
    host:
      opts.host ??
      createRenderHost({
        ...('gpu' in opts ? { gpu: opts.gpu } : {}),
        ...(opts.requestFrame ? { requestFrame: opts.requestFrame } : {}),
        ...(opts.cancelFrame ? { cancelFrame: opts.cancelFrame } : {}),
        ...(opts.fixedDt ? { fixedDt: opts.fixedDt } : {}),
        now,
        log,
        storageBytes: freeParticleBytes(particleCount),
      }),
    status: { state: 'idle' },
    listeners: new Set<(s: EngineStatus) => void>(),
    initPromise: null,
    canvas: null,
    gpu: null,
    dead: false,
    lost: null,
    recovering: false,
    epoch: 0,
    lastGood: {
      compute: null,
      render: null,
    },
    stagedCode: new Map<string, string>(),
    wantRunning: false,
    attached: false,
    midiSource: null,
    freePaused: false,
    pendingSwaps: [],
    dispatches: 0,
    reseeds: 0,
    reseedReadAt: Number.NEGATIVE_INFINITY,
    slots,
    group: createRevisionGroup({ compute: slots.compute, render: slots.render }),
    waiters: {
      compute: new Map<number, Waiter>(),
      render: new Map<number, Waiter>(),
    },
    removePasses: [],
    removeView: null,
    view: {
      name: STAGE1_VIEW,
      canvasSize: () => ({ width: self.canvas?.width ?? 1, height: self.canvas?.height ?? 1 }),
      output: () => (self.gpu && !self.dead ? self.gpu.context.getCurrentTexture() : null),
      camera: () => null,
    },
    frames: 0,
    fps: 0,
    fpsWindowStart: null,
    fpsWindowFrames: 0,
    client: { order: -10, frame: (f) => frameEngine(self, f) },
  };
  return self;
}

/** Provide the 16 normalized MIDI slots read into the Params uniform every frame. */
export function setMidiSourceEngine(self: Engine, source: (() => ArrayLike<number>) | null): void {
  self.midiSource = source;
}

// --- lifecycle -----------------------------------------------------------

/**
 * Idempotent: the first call creates the device and buffers; later calls with
 * the same canvas return the same promise. A different canvas is reconfigured
 * on the same device (particle state is kept).
 */
export function initEngine(self: Engine, canvas: HTMLCanvasElement): Promise<void> {
  if (self.status.state === 'disposed') return Promise.reject(new Error('engine disposed'));
  if (!self.initPromise) {
    self.canvas = canvas;
    self.initPromise = doInitEngine(self, canvas).catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      self.log.error(`[engine] init failed: ${message}`);
      if (!self.dead) setStatusEngine(self, { state: 'error', message });
      throw e;
    });
  } else if (canvas !== self.canvas) {
    self.canvas = canvas;
    self.initPromise = self.initPromise.then(() => {
      if (self.gpu) self.gpu.context = configureCanvasRenderHost(self.host, canvas).context;
    });
  }
  return self.initPromise;
}

/** Start (or resume) the frame loop; safe to call repeatedly and before init resolves. */
export function startEngine(self: Engine): void {
  self.wantRunning = true;
  ensureLoopEngine(self);
}

export function stopEngine(self: Engine): void {
  self.wantRunning = false;
  detachEngine(self);
  if (self.gpu && !self.dead) {
    setStatusEngine(self, { state: 'stopped' });
    // No frame boundary is coming: a staged apply goes live now (see swapWhileStopped).
    swapWhileStoppedEngine(self);
  }
}

export function disposeEngine(self: Engine): void {
  if (self.status.state === 'disposed') return;
  self.dead = true; // before stop(): pending applies resolve 'disposed', not swapped
  stopEngine(self);
  resolveAllWaitersEngine(self, 'disposed');
  clearRevisionSlot(self.slots.compute);
  clearRevisionSlot(self.slots.render);
  for (const r of self.removePasses.splice(0)) r();
  if (self.gpu) {
    disposeFreeParticlesGpu(self.gpu.free);
    self.gpu = null;
  }
  // The device belongs to the host: destroyed only when this Engine created the host.
  if (self.ownsHost) disposeRenderHost(self.host);
  setStatusEngine(self, { state: 'disposed' });
}

export function getStatusEngine(self: Engine): EngineStatus {
  return self.status;
}

/** Returns an unsubscribe function (usable directly as a React effect cleanup). */
export function subscribeEngine(self: Engine, listener: (s: EngineStatus) => void): () => void {
  self.listeners.add(listener);
  return () => void self.listeners.delete(listener);
}

export function getStatsEngine(self: Engine): EngineStats {
  return {
    fps: self.fps,
    frames: self.frames,
    computeRevision: revisionSlotCurrent(self.slots.compute)?.revision ?? null,
    renderRevision: revisionSlotCurrent(self.slots.render)?.revision ?? null,
    particleCount: self.particleCount,
    width: self.canvas?.width ?? 0,
    height: self.canvas?.height ?? 0,
    reseeds: self.reseeds,
  };
}

/**
 * R416 `particles.reset`: every free particle back to its spawn (a GPU buffer copy from the kept spawn,
 * submitted before the next frame's compute; CS06). False when there is no GPU state (initializing / recovering).
 */
export function resetParticlesEngine(self: Engine): boolean {
  const gpu = self.gpu;
  if (!gpu || self.dead) return false;
  resetFreeParticlesGpu(gpu.free);
  return true;
}

/**
 * Read back the first `count` particles (raw floats, FREE_LAYOUT.particle
 * order). Verification/test use: proves particle state survives an apply.
 */
export async function readParticlesEngine(self: Engine, count: number): Promise<Float32Array> {
  const gpu = self.gpu;
  if (!gpu || self.dead) throw new Error('engine not ready');
  return readParticlesFreeParticlesGpu(gpu.free, count);
}

/**
 * Stop / resume stepping the particle simulation (the compute dispatch); the draw and every
 * other part of the frame keep running, the particles just hold still. The stage-3 free lane
 * asleep (Throttle <= 0.01 for 1 s) pauses it and the stage-3 view resumes it when it closes,
 * so stage 1 is unaffected whenever stage 3 is not open.
 */
export function setFreeParticlesPausedEngine(self: Engine, paused: boolean): void {
  self.freePaused = paused;
}

export function isFreeParticlesPausedEngine(self: Engine): boolean {
  return self.freePaused;
}

/**
 * The free-particles lane's GPU state (particle buffer, layouts, draw helpers) once initialised;
 * null before init / after dispose / device loss. The stage-3 `FreeParticlesPass` draws it.
 */
export function getFreeParticlesEngine(self: Engine): FreeParticlesGpu | null {
  return self.dead ? null : (self.gpu?.free ?? null);
}

// --- apply ---------------------------------------------------------------

/** Build a compute pipeline from WGSL (entry point `main`) and swap it in at the next frame. */
export function applyComputeEngine(
  self: Engine,
  wgsl: string,
  revision: number,
): Promise<ApplyResult> {
  return applyEngine(self, 'compute', wgsl, revision);
}

/** Same path for a render shader (entry points `vs` / `fs`). Not exposed in the stage-1 UI. */
export function applyRenderEngine(
  self: Engine,
  wgsl: string,
  revision: number,
): Promise<ApplyResult> {
  return applyEngine(self, 'render', wgsl, revision);
}

/**
 * A newer `revision` was issued upstream (call it before compiling, in issue
 * order). It becomes the latest for `kind` even if it never reaches
 * applyCompute/applyRender (e.g. it fails in Naga), so an older revision still
 * building is never swapped in; a staged one resolves as 'stale'.
 */
export function supersedeEngine(self: Engine, kind: ShaderKind, revision: number): void {
  const { superseded, dropped } = supersedeRevision(
    self.slots[kind] as RevisionSlot<unknown>,
    revision,
  );
  if (superseded && dropped?.revision != null)
    resolveWaiterEngine(self, kind, dropped.revision, 'stale', null);
}

async function applyEngine(
  self: Engine,
  kind: ShaderKind,
  code: string,
  revision: number,
): Promise<ApplyResult> {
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
    deviceLost: status === 'disposed' ? self.lost : null,
  });
  if (self.dead) return result('disposed');
  if (!self.initPromise) {
    return result('failed', {
      pipelineError: { kind: 'pipeline', message: 'engine not initialized' },
    });
  }
  if (self.recovering) {
    return result('failed', { pipelineError: { kind: 'pipeline', message: RECOVERING_MESSAGE } });
  }
  const slot = self.slots[kind] as RevisionSlot<unknown>;
  // Accept synchronously so call order defines "latest".
  const { accepted, dropped } = acceptRevision(slot, revision);
  if (!accepted) return result('stale');
  if (dropped?.revision != null) resolveWaiterEngine(self, kind, dropped.revision, 'stale', null);

  try {
    await self.initPromise;
  } catch {
    return result('failed', {
      pipelineError: { kind: 'pipeline', message: 'engine failed to initialize' },
    });
  }
  const gpu = self.gpu;
  if (self.dead) return result('disposed');
  if (!gpu || self.recovering) {
    return result('failed', { pipelineError: { kind: 'pipeline', message: RECOVERING_MESSAGE } });
  }
  const epoch = self.epoch;

  const built =
    kind === 'compute'
      ? await buildPipeline(
          gpu.device,
          code,
          (m) =>
            gpu.device.createComputePipelineAsync(computeDescriptorFreeParticlesGpu(gpu.free, m)),
          self.now,
        )
      : await buildPipeline(
          gpu.device,
          code,
          (m) =>
            gpu.device.createRenderPipelineAsync(renderDescriptorFreeParticlesGpu(gpu.free, m)),
          self.now,
        );
  const fields = {
    messages: built.messages,
    pipelineError: built.ok ? null : built.pipelineError,
    timings: { ...built.timings, firstFrameAt: null },
  };
  if (self.dead) return result('disposed', fields);
  if (!isLatestRevision(slot, revision)) return result('stale', fields);
  // Built on a device that was lost meanwhile: never stage it on the new one.
  if (self.epoch !== epoch) {
    return result('failed', {
      ...fields,
      pipelineError: { kind: 'pipeline', message: RECOVERING_MESSAGE },
    });
  }
  if (!built.ok) return result('failed', fields);

  return new Promise<ApplyResult>((resolve) => {
    self.waiters[kind].set(revision, (status, firstFrameAt, message) =>
      resolve(
        status === 'failed'
          ? result('failed', {
              ...fields,
              pipelineError: { kind: 'pipeline', message: message ?? RECOVERING_MESSAGE },
            })
          : result(status, { ...fields, timings: { ...fields.timings, firstFrameAt } }),
      ),
    );
    self.stagedCode.set(`${kind}:${revision}`, code);
    // Typed per kind above; the slot for `kind` holds that pipeline type.
    stageRevision(slot, revision, built.pipeline);
    if (!self.attached) swapWhileStoppedEngine(self);
  });
}

/**
 * One edit that needs BOTH pipelines (compute step + the render shader that draws its output):
 * both are built, then staged and swapped together at one frame boundary (decision 0011 #15:
 * never half applied). If either fails to build nothing changes and the last-good pair keeps
 * running. Revisions are shared with the single-kind applies (the newest accept wins per slot).
 */
export async function applyGroupEngine(
  self: Engine,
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
    deviceLost: status === 'disposed' ? self.lost : null,
  });
  const failed = (message: string) =>
    result('failed', { pipelineError: { kind: 'pipeline', message } });
  if (self.dead) return result('disposed');
  if (!self.initPromise) return failed('engine not initialized');
  if (self.recovering) return failed(RECOVERING_MESSAGE);
  const { accepted, dropped } = self.group.accept(revision);
  if (!accepted) return result('stale');
  for (const kind of ['compute', 'render'] as const) {
    const d = dropped[kind];
    if (d?.revision != null) resolveWaiterEngine(self, kind, d.revision, 'stale', null);
  }
  try {
    await self.initPromise;
  } catch {
    return failed('engine failed to initialize');
  }
  const gpu = self.gpu;
  if (self.dead) return result('disposed');
  if (!gpu || self.recovering) return failed(RECOVERING_MESSAGE);
  const epoch = self.epoch;
  const [compute, render] = await Promise.all([
    buildPipeline(
      gpu.device,
      code.compute,
      (m) => gpu.device.createComputePipelineAsync(computeDescriptorFreeParticlesGpu(gpu.free, m)),
      self.now,
    ),
    buildPipeline(
      gpu.device,
      code.render,
      (m) => gpu.device.createRenderPipelineAsync(renderDescriptorFreeParticlesGpu(gpu.free, m)),
      self.now,
    ),
  ]);
  const bad = !compute.ok ? compute : !render.ok ? render : null;
  const fields = {
    messages: [...compute.messages, ...render.messages],
    pipelineError: bad && !bad.ok ? bad.pipelineError : null,
    timings: { ...compute.timings, firstFrameAt: null },
  };
  if (self.dead) return result('disposed', fields);
  if (!self.group.isLatest(revision)) return result('stale', fields);
  if (self.epoch !== epoch) return failed(RECOVERING_MESSAGE);
  if (bad || !compute.ok || !render.ok) return result('failed', fields);

  return new Promise<ApplyResult>((resolve) => {
    // The compute waiter stands for the group; the render key resolves with it (no waiter).
    self.waiters.compute.set(revision, (status, firstFrameAt, message) =>
      resolve(
        status === 'failed'
          ? failed(message ?? RECOVERING_MESSAGE)
          : result(status, { ...fields, timings: { ...fields.timings, firstFrameAt } }),
      ),
    );
    self.stagedCode.set(`compute:${revision}`, code.compute);
    self.stagedCode.set(`render:${revision}`, code.render);
    self.group.stageAll(revision, { compute: compute.pipeline, render: render.pipeline });
    if (!self.attached) swapWhileStoppedEngine(self);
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
function swapWhileStoppedEngine(self: Engine): void {
  const swapped = self.group.swapAll();
  commitSwapsEngine(self, swapped);
  for (const kind of ['compute', 'render'] as const) {
    const entry = swapped[kind];
    if (entry?.revision != null) resolveWaiterEngine(self, kind, entry.revision, 'applied', null);
  }
}

/** Remember the source of every pipeline that just went live (device recovery rebuilds them). */
function commitSwapsEngine(
  self: Engine,
  swapped: Partial<Record<ShaderKind, SlotEntry<unknown>>>,
): void {
  for (const kind of ['compute', 'render'] as const) {
    const rev = swapped[kind]?.revision;
    if (rev == null) continue;
    const code = self.stagedCode.get(`${kind}:${rev}`);
    if (code !== undefined) self.lastGood[kind] = code;
    for (const key of [...self.stagedCode.keys()]) {
      if (key.startsWith(`${kind}:`) && Number(key.slice(kind.length + 1)) <= rev)
        self.stagedCode.delete(key);
    }
  }
}

function resolveWaiterEngine(
  self: Engine,
  kind: ShaderKind,
  revision: number,
  status: WaiterStatus,
  firstFrameAt: number | null,
  message?: string,
): void {
  const w = self.waiters[kind].get(revision);
  if (!w) return;
  self.waiters[kind].delete(revision);
  w(status, firstFrameAt, message);
}

function resolveAllWaitersEngine(
  self: Engine,
  status: 'stale' | 'disposed' | 'failed',
  message?: string,
): void {
  for (const kind of ['compute', 'render'] as const) {
    for (const rev of [...self.waiters[kind].keys()])
      resolveWaiterEngine(self, kind, rev, status, null, message);
  }
}

// --- init ----------------------------------------------------------------

async function doInitEngine(self: Engine, canvas: HTMLCanvasElement): Promise<void> {
  self.initCount++;
  self.log.log(`[engine] init #${self.initCount} (${self.particleCount} particles)`);
  setStatusEngine(self, { state: 'initializing' });
  const device = await acquireDeviceRenderHost(self.host);
  if (self.dead) return;
  const lost = lostRenderHost(self.host);
  if (lost) {
    onDeviceLostEngine(self, lost);
    return;
  }
  onDeviceLostRenderHost(self.host, (l) => onDeviceLostEngine(self, l));
  // Before the views that draw the particles (stage-3 passes restore at order 0).
  onDeviceRestoredRenderHost(self.host, (d) => restoreEngine(self, d), -10);
  onRecoveryFailedRenderHost(self.host, (l) => {
    if (self.dead) return;
    self.dead = true;
    setStatusEngine(self, { state: 'device-lost', reason: l.reason, message: l.message });
  });
  const { context, format } = configureCanvasRenderHost(self.host, canvas);

  const free = createFreeParticlesGpu(device, {
    count: self.particleCount,
    format: GRAPH_SCENE_FORMAT,
  });
  const gpu: Gpu = { device, context, format, free };

  const [compute, render] = await Promise.all([
    buildPipeline(
      device,
      self.opts.initialComputeWgsl,
      (m) => device.createComputePipelineAsync(computeDescriptorFreeParticlesGpu(free, m)),
      self.now,
    ),
    buildPipeline(
      device,
      self.opts.renderWgsl ?? freeRenderWgsl('orbit'),
      (m) => device.createRenderPipelineAsync(renderDescriptorFreeParticlesGpu(free, m)),
      self.now,
    ),
  ]);
  if (self.dead) return;
  if (!render.ok) {
    throw new Error(
      `render pipeline failed: ${JSON.stringify(render.messages)} ${render.pipelineError?.message ?? ''}`,
    );
  }
  setRevisionSlotInitial(self.slots.render, render.pipeline);
  if (compute.ok) setRevisionSlotInitial(self.slots.compute, compute.pipeline);
  else {
    // Keep going: particles are drawn but not simulated until an apply succeeds.
    self.log.error(
      '[engine] initial compute pipeline failed',
      compute.messages,
      compute.pipelineError,
    );
  }
  self.gpu = gpu;
  addGraphPassesEngine(self);
  setStatusEngine(self, { state: 'ready' });
  ensureLoopEngine(self);
}

/** The stage-1 view's passes: clear to black, then the orbit draw of the particles. */
function addGraphPassesEngine(self: Engine): void {
  const draw: GraphPass = {
    name: 'stage1-particles',
    queue: 'transparent',
    views: [STAGE1_VIEW],
    writes: [GRAPH_SCENE],
    // true per-step dispatches: frame.steps of them, each with the fixed dt (uniform below)
    compute: (encoder, frame) => {
      const gpu = self.gpu;
      const compute = revisionSlotCurrent(self.slots.compute);
      if (!gpu || !compute || self.freePaused) return;
      const { steps } = frameSteps(frame);
      for (let i = 0; i < steps; i++)
        encodeComputeFreeParticlesGpu(gpu.free, encoder, compute.value);
      self.dispatches += steps;
      // R416: the re-seed flag, 4 Hz (one copy in flight)
      const t = self.now();
      if (steps > 0 && t - self.reseedReadAt >= RESEED_READ_MS) {
        if (encodeReseedReadFreeParticlesGpu(gpu.free, encoder)) self.reseedReadAt = t;
      }
    },
    // the graph frame was submitted: staged applies are live, count the frame
    afterSubmit: () => afterGraphSubmitEngine(self),
    encode: (encoder, ctx) => {
      const gpu = self.gpu;
      const render = revisionSlotCurrent(self.slots.render);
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
  self.removePasses = [
    addPassRenderHost(
      self.host,
      clearPass({
        name: 'stage1-clear',
        color: GRAPH_SCENE,
        clearColor: { r: 0, g: 0, b: 0, a: 1 },
        views: [STAGE1_VIEW],
      }),
    ),
    addPassRenderHost(self.host, draw),
  ];
}

/**
 * The device is gone (T410, decision 0011 #15): the host brings up a new one and calls
 * `restore`. Until then there is no GPU state (`gpu` null: the view draws nothing, applies fail
 * with a short "recovering" message). The slots (revisions, last-good sources) are kept.
 */
function onDeviceLostEngine(self: Engine, info: DeviceLost): void {
  if (self.status.state === 'disposed' || self.dead) return;
  self.log.error(`[engine] device lost (${info.reason}): ${info.message}; recovering`);
  self.lost = { reason: info.reason, message: info.message };
  self.recovering = true;
  self.epoch++;
  self.gpu = null;
  resolveAllWaitersEngine(self, 'failed', RECOVERING_MESSAGE);
  setStatusEngine(self, { state: 'recovering', reason: info.reason, message: info.message });
}

/**
 * Host restore handler: rebuild the engine's GPU state on the new device from the last-good
 * sources (the pipelines that last went live, else the built-in initial ones). Particle state is
 * re-seeded (the buffer died with the device); params / MIDI / revisions are untouched.
 */
async function restoreEngine(self: Engine, device: GPUDevice): Promise<void> {
  if (self.dead || !self.canvas || !self.initPromise) return;
  const { context, format } = configureCanvasRenderHost(self.host, self.canvas);
  const free = createFreeParticlesGpu(device, {
    count: self.particleCount,
    format: GRAPH_SCENE_FORMAT,
  });
  const [compute, render] = await Promise.all([
    buildPipeline(
      device,
      self.lastGood.compute ?? self.opts.initialComputeWgsl,
      (m) => device.createComputePipelineAsync(computeDescriptorFreeParticlesGpu(free, m)),
      self.now,
    ),
    buildPipeline(
      device,
      self.lastGood.render ?? self.opts.renderWgsl ?? freeRenderWgsl('orbit'),
      (m) => device.createRenderPipelineAsync(renderDescriptorFreeParticlesGpu(free, m)),
      self.now,
    ),
  ]);
  if (self.dead) return;
  if (!render.ok) {
    throw new Error(
      `render pipeline failed on the new device: ${JSON.stringify(render.messages)} ${render.pipelineError?.message ?? ''}`,
    );
  }
  replaceRevisionSlotLive(self.slots.render, render.pipeline);
  if (compute.ok) replaceRevisionSlotLive(self.slots.compute, compute.pipeline);
  else self.log.error('[engine] compute pipeline failed on the new device', compute.messages);
  self.gpu = { device, context, format, free };
  self.lost = null;
  self.recovering = false;
  setStatusEngine(self, self.attached ? { state: 'running' } : { state: 'ready' });
  self.log.log('[engine] restored on the new device');
}

// --- frame (host client) -------------------------------------------------

function ensureLoopEngine(self: Engine): void {
  if (!self.wantRunning || self.dead || !self.gpu || self.attached) return;
  self.attached = true;
  addClientRenderHost(self.host, self.client);
  self.removeView = addViewRenderHost(self.host, self.view);
  setStatusEngine(self, { state: 'running' });
}

function detachEngine(self: Engine): void {
  if (!self.attached) return;
  self.attached = false;
  removeClientRenderHost(self.host, self.client);
  self.removeView?.();
  self.removeView = null;
}

/**
 * One host frame (before the graph frame): swap staged pipelines (frame boundary) and write the
 * step uniform (fixed dt; shader `time` = real elapsed time, the host clock). The graph then
 * dispatches the simulation once per fixed step and draws the orbit view, in one submit.
 */
function frameEngine(self: Engine, f: HostFrame): void {
  const gpu = self.gpu;
  if (!self.wantRunning || self.dead || !gpu) return;
  resizeCanvasEngine(self);
  const canvas = self.canvas!;

  // Frame boundary: swap in staged latest revisions before encoding.
  const swapped = self.group.swapAll();
  commitSwapsEngine(self, swapped);

  // The orbit projection's aspect = the render target's (render resolution, not the canvas).
  const size = viewRenderSizeRenderHost(self.host, { width: canvas.width, height: canvas.height });
  writeParamsFreeParticlesGpu(gpu.free, {
    time: f.time,
    deltaTime: f.fixedDt,
    timeline: timelineClockOf(f),
    width: size.width,
    height: size.height,
    midi: self.midiSource?.(),
  });

  // The compute dispatches and the submit are the graph's (`stage1-particles.compute`, T406);
  // applies resolve in its afterSubmit.
  for (const kind of ['compute', 'render'] as const)
    self.pendingSwaps.push([kind, swapped[kind] ?? null]);
}

/** After the graph frame's submit: resolve the applies swapped in at its boundary, count it. */
function afterGraphSubmitEngine(self: Engine): void {
  const submittedAt = self.now();
  if (self.gpu) {
    afterSubmitReseedFreeParticlesGpu(self.gpu.free, () => {
      if (self.reseeds === 0)
        self.log.warn('[engine] particles re-seeded (non-finite or beyond the bound)');
      self.reseeds++;
    });
  }
  for (const [kind, entry] of self.pendingSwaps.splice(0)) {
    if (entry?.revision != null)
      resolveWaiterEngine(self, kind, entry.revision, 'applied', submittedAt);
  }
  countFrameEngine(self, submittedAt);
}

function resizeCanvasEngine(self: Engine): void {
  const c = self.canvas;
  if (!c) return;
  const dpr = globalThis.devicePixelRatio ?? 1;
  const w = Math.max(1, Math.floor(c.clientWidth * dpr));
  const h = Math.max(1, Math.floor(c.clientHeight * dpr));
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
}

function countFrameEngine(self: Engine, t: number): void {
  self.frames++;
  if (self.fpsWindowStart === null) {
    self.fpsWindowStart = t;
    self.fpsWindowFrames = 0;
    return;
  }
  self.fpsWindowFrames++;
  const elapsed = t - self.fpsWindowStart;
  if (elapsed >= 500) {
    self.fps = (self.fpsWindowFrames * 1000) / elapsed;
    self.fpsWindowStart = t;
    self.fpsWindowFrames = 0;
  }
}

function setStatusEngine(self: Engine, s: EngineStatus): void {
  const prev = self.status;
  if (prev.state === s.state && JSON.stringify(prev) === JSON.stringify(s)) return;
  self.status = s;
  for (const l of self.listeners) l(s);
}

export type { ShaderMessage, PipelineError };
