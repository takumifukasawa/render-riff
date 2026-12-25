// WebGPU Engine (no React): the stage-1 owner of the free-particles lane and a CLIENT of the
// render host (host/render-host.ts, T403): the host owns the device and the one frame loop; the
// Engine owns its canvas context, the simulation stepping (fixed dt from the host's
// TimeAccumulator) and the "build -> diagnostics -> swap at frame boundary" path.
//
// G2c: the simulation is the `freeParticles` effect (packages/vfx effects/free-particles.vfx.json)
// run as an ordinary VFX lane (`LaneGpu`): an apply builds a new lane that adopts the particle pool
// of the live one (particle state is kept) and swaps it in at a frame boundary. The lane never
// sleeps (no Throttle). `FreeParticlesGpu` draws the lane's 80 B particle buffer (stage-1 orbit);
// stage 3 runs lanes of its own (FU3), and the lane here rests while that view is open.
//
// T404: the orbit DRAW is on the host's render graph (view `stage1`: `stage1-clear` +
// `stage1-particles`, then the host's letterboxed `present` into the canvas, at the render
// resolution). T406: the simulation is the compute node of `stage1-particles` (one lane step per
// fixed step, in the graph frame's single encoder, before the views draw): the Engine never
// submits. T405: the orbit draw writes the linear rgba16float `scene`.
import {
  buildPipeline,
  CAMERA_UNIFORM_BYTES,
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
  swapRevisionSlot,
  setRevisionSlotInitial,
  replaceRevisionSlotLive,
  timelineClockOf,
} from '@render-riff/gpu-pass';
import {
  freeParticleBytes,
  freeRenderWgsl,
  FreeParticlesGpu,
  disposeFreeParticlesGpu,
  readParticlesFreeParticlesGpu,
  renderDescriptorFreeParticlesGpu,
  createFreeParticlesGpu,
  drawOrbitFreeParticlesGpu,
  writeParamsFreeParticlesGpu,
  writeLaneHostParams,
  type LaneGpu,
  type LaneBuildError,
  type ResolvedEffect,
  buildErrorsOf,
  capacityLaneGpu,
  createLaneGpuAsync,
  disposeLaneGpu,
  afterSubmitLaneGpu,
  resetLaneGpu,
  simulateLaneGpu,
  takeOverLaneGpu,
  MAX_SIM_STEPS,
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

/**
 * G2c: what a `compute` apply builds: the `freeParticles` effect (its acceleration module
 * compiled) and, optionally, the post kernel text to use instead of the generated one (the apply
 * controller's kernel: identical unless a dev substitution changed it).
 */
export interface FreeLaneSource {
  effect: ResolvedEffect;
  post: string | null;
}

export interface EngineStats {
  fps: number;
  frames: number;
  /** null: the built-in initial lane. */
  computeRevision: number | null;
  renderRevision: number | null;
  particleCount: number;
  width: number;
  height: number;
  /** R416: counter readbacks (4 Hz) that found newly re-seeded particles (Engine.reseeds). */
  reseeds: number;
}

export interface EngineOptions {
  /** The built-in lane (the default acceleration, compiled at build time). */
  initialLane: FreeLaneSource;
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
  /** The draw side over the live lane's particle buffer (null until a lane is live). */
  free: FreeParticlesGpu | null;
  /** Game camera block the lane's spawn kernel binds (zeros: stage 1 has no capture). */
  camera: GPUBuffer;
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

type Built<T> =
  | { ok: true; value: T; messages: ShaderMessage[]; timings: BuildTimings }
  | {
      ok: false;
      messages: ShaderMessage[];
      pipelineError: PipelineError | null;
      timings: BuildTimings;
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
  /** Sources of what last went live (rebuilt on a new device, T410). */
  readonly lastGood: { compute: FreeLaneSource | null; render: string | null };
  /** Sources of staged builds by `kind:revision`, promoted to `lastGood` when they swap in. */
  readonly stagedCode: Map<string, FreeLaneSource | string>;
  wantRunning: boolean;
  /** Registered with the host (the frame loop calls `client.frame`). */
  attached: boolean;
  midiSource: (() => ArrayLike<number>) | null;
  /** The lane does not step and the view rests (stage 3 is open; setFreeParticlesPausedEngine). */
  freePaused: boolean;
  /** Pipelines swapped at a frame boundary, resolved after the graph submit. */
  readonly pendingSwaps: [ShaderKind, SlotEntry<unknown> | null][];
  /** Lane steps recorded since creation (one per fixed step; tests / stats). */
  dispatches: number;
  /**
   * R416: lane counter readbacks (4 Hz) that found newly re-seeded particles (the lane re-seeds a
   * particle that went non-finite / beyond the bound in place), cumulative over devices. HUD
   * `reseeds`; the Console line comes from its growth.
   */
  reseeds: number;
  /** R416: the pool's cumulative re-seed counter at the last readback (per pool). */
  reseedSeen: { pool: GPUBuffer | null; count: number };
  /** Host time / fixed dt of the current frame (the lane steps' clock). */
  clock: { time: number; fixedDt: number };
  readonly slots: {
    /** G2c: the live / staged `freeParticles` lanes. */
    compute: RevisionSlot<LaneGpu>;
    render: RevisionSlot<GPURenderPipeline>;
  };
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
  const particleCount = opts.initialLane.effect.def.capacity;
  const now = opts.now ?? (() => performance.now());
  const log = opts.log ?? console;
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
    lastGood: { compute: null, render: null },
    stagedCode: new Map<string, FreeLaneSource | string>(),
    wantRunning: false,
    attached: false,
    midiSource: null,
    freePaused: false,
    pendingSwaps: [],
    dispatches: 0,
    reseeds: 0,
    reseedSeen: { pool: null, count: 0 },
    clock: { time: 0, fixedDt: 1 / 120 },
    slots: {
      compute: createRevisionSlot<LaneGpu>(),
      render: createRevisionSlot<GPURenderPipeline>(),
    },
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
      resting: () => self.freePaused,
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
  const live = revisionSlotCurrent(self.slots.compute)?.value;
  const staged = clearRevisionSlot(self.slots.compute)?.value;
  for (const lane of [staged, live]) if (lane) disposeLaneGpu(lane);
  clearRevisionSlot(self.slots.render);
  for (const r of self.removePasses.splice(0)) r();
  if (self.gpu) {
    if (self.gpu.free) disposeFreeParticlesGpu(self.gpu.free);
    self.gpu.camera.destroy();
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
 * R416 `particles.reset`: every free particle back to its spawn (the lane's next step re-seeds
 * every slot in place, G2c). False when there is no lane (initializing / recovering).
 */
export function resetParticlesEngine(self: Engine): boolean {
  const lane = liveLaneEngine(self);
  if (!lane) return false;
  resetLaneGpu(lane);
  return true;
}

/**
 * Read back the first `count` particles (FREE_LAYOUT.particle floats: 8 per particle, slot
 * order). Verification/test use: proves particle state survives an apply.
 */
export async function readParticlesEngine(self: Engine, count: number): Promise<Float32Array> {
  const free = self.dead ? null : (self.gpu?.free ?? null);
  if (!free) throw new Error('engine not ready');
  return readParticlesFreeParticlesGpu(free, count);
}

/**
 * Rest / go on: while paused the stage-1 lane does not step, its particles keep their state and the
 * stage-1 view is not drawn (S1H, host/view-rest.ts); applies still go live, on the submit of the
 * frame the other views draw. The stage-3 view pauses it for as long as it is open (FU3: the free
 * particles are lanes of its own there), whatever any Throttle is.
 */
export function setFreeParticlesPausedEngine(self: Engine, paused: boolean): void {
  self.freePaused = paused;
}

export function isFreeParticlesPausedEngine(self: Engine): boolean {
  return self.freePaused;
}

function liveLaneEngine(self: Engine): LaneGpu | null {
  if (!self.gpu || self.dead) return null;
  return revisionSlotCurrent(self.slots.compute)?.value ?? null;
}

// --- apply ---------------------------------------------------------------

/**
 * G2c: build a `freeParticles` lane from `src` that takes over the live lane's particles and
 * swap it in at the next frame. Failure: the post kernel's WebGPU messages / pipeline error (the
 * caller maps them back to the user's text), the live lane keeps running.
 */
export function applyComputeEngine(
  self: Engine,
  src: FreeLaneSource,
  revision: number,
): Promise<ApplyResult> {
  return applyEngine(self, 'compute', src, revision, (gpu, epoch) =>
    buildLaneEngine(self, gpu.device, src, epoch),
  );
}

/** Same path for the orbit render shader (entry points `vs` / `fs`). Not exposed in the UI. */
export function applyRenderEngine(
  self: Engine,
  wgsl: string,
  revision: number,
): Promise<ApplyResult> {
  return applyEngine(self, 'render', wgsl, revision, (gpu) => buildRenderEngine(self, gpu, wgsl));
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
  if (superseded && dropped) dropEngine(self, kind, dropped);
}

/** A staged entry that will never go live: resolve its waiter stale, free a lane. */
function dropEngine(self: Engine, kind: ShaderKind, entry: SlotEntry<unknown>): void {
  if (kind === 'compute') disposeLaneGpu(entry.value as LaneGpu);
  if (entry.revision != null) resolveWaiterEngine(self, kind, entry.revision, 'stale', null);
}

/** The orbit render pipeline, against the draw object's layout (needs a live lane's buffer). */
async function buildRenderEngine(
  self: Engine,
  gpu: Gpu,
  wgsl: string,
): Promise<Built<GPURenderPipeline>> {
  const free = gpu.free;
  if (!free) {
    const message = 'no particle buffer yet (the lane did not build)';
    return {
      ok: false,
      messages: [],
      pipelineError: { kind: 'pipeline', message },
      timings: { ...NO_TIMINGS },
    };
  }
  const r = await buildPipeline(
    gpu.device,
    wgsl,
    (m) => gpu.device.createRenderPipelineAsync(renderDescriptorFreeParticlesGpu(free, m)),
    self.now,
  );
  return r.ok
    ? { ok: true, value: r.pipeline, messages: r.messages, timings: r.timings }
    : {
        ok: false,
        messages: r.messages,
        pipelineError: r.pipelineError ?? null,
        timings: r.timings,
      };
}

/**
 * One lane build (every kernel created async: the swap never waits for a compile). `adopt`: the
 * live lane on the same device, so the new lane shares its particle pool.
 */
async function buildLaneEngine(
  self: Engine,
  device: GPUDevice,
  src: FreeLaneSource,
  epoch: number | null,
): Promise<Built<LaneGpu>> {
  const t0 = self.now();
  const live = revisionSlotCurrent(self.slots.compute)?.value ?? null;
  const adopt = epoch !== null && live && live.device === device ? live : null;
  const post = src.post;
  try {
    const lane = await createLaneGpuAsync(device, src.effect, {
      now: self.now,
      adopt,
      patchShaders: post !== null ? (s) => ({ ...s, post }) : null,
    });
    return {
      ok: true,
      value: lane,
      messages: [],
      timings: { moduleMs: 0, compilationInfoMs: 0, pipelineMs: self.now() - t0 },
    };
  } catch (e) {
    const kernels = (e as Partial<LaneBuildError>).kernels ?? [];
    const k = kernels.find((x) => x.name === 'post') ?? kernels[0];
    return {
      ok: false,
      messages: [...(k?.messages ?? [])],
      pipelineError: k
        ? k.pipelineError
        : { kind: 'pipeline', message: buildErrorsOf(e).join('; ') },
      timings: { moduleMs: 0, compilationInfoMs: 0, pipelineMs: self.now() - t0 },
    };
  }
}

async function applyEngine<T>(
  self: Engine,
  kind: ShaderKind,
  code: FreeLaneSource | string,
  revision: number,
  build: (gpu: Gpu, epoch: number) => Promise<Built<T>>,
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
  if (dropped) dropEngine(self, kind, dropped);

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

  const built = await build(gpu, epoch);
  const fields = {
    messages: built.messages,
    pipelineError: built.ok ? null : built.pipelineError,
    timings: { ...built.timings, firstFrameAt: null },
  };
  const discard = () => {
    if (built.ok && kind === 'compute') disposeLaneGpu(built.value as LaneGpu);
  };
  if (self.dead) {
    discard();
    return result('disposed', fields);
  }
  if (!isLatestRevision(slot, revision)) {
    discard();
    return result('stale', fields);
  }
  // Built on a device that was lost meanwhile: never stage it on the new one.
  if (self.epoch !== epoch) {
    discard();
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
    stageRevision(slot, revision, built.value);
    if (!self.attached) swapWhileStoppedEngine(self);
  });
}

/**
 * Frame boundary: swap in the staged latest revisions. A new lane takes over the live lane's
 * pool position (its alive list, frame counter, a pending reset; `takeOverLaneGpu`) and the old
 * lane is released (the shared pool stays with the new one).
 */
function swapAllEngine(self: Engine): Partial<Record<ShaderKind, SlotEntry<unknown>>> {
  const prev = revisionSlotCurrent(self.slots.compute)?.value ?? null;
  const compute = swapRevisionSlot(self.slots.compute);
  if (compute && prev && compute.value !== prev) {
    const next = compute.value;
    if (next.particles === prev.particles) {
      next.adoptedFrom = prev;
      takeOverLaneGpu(next);
    }
    disposeLaneGpu(prev);
  }
  if (compute) bindLaneEngine(self);
  const render = swapRevisionSlot(self.slots.render);
  return {
    ...(compute ? { compute: compute as SlotEntry<unknown> } : {}),
    ...(render ? { render: render as SlotEntry<unknown> } : {}),
  };
}

/** The draw object follows the live lane's particle buffer (a new pool = a new draw object). */
function bindLaneEngine(self: Engine): void {
  const gpu = self.gpu;
  const lane = revisionSlotCurrent(self.slots.compute)?.value;
  if (!gpu || !lane || gpu.free?.particles === lane.particles) return;
  if (gpu.free) disposeFreeParticlesGpu(gpu.free);
  gpu.free = createFreeParticlesGpu(gpu.device, {
    count: capacityLaneGpu(lane),
    particles: lane.particles,
    format: GRAPH_SCENE_FORMAT,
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
  const swapped = swapAllEngine(self);
  commitSwapsEngine(self, swapped);
  for (const kind of ['compute', 'render'] as const) {
    const entry = swapped[kind];
    if (entry?.revision != null) resolveWaiterEngine(self, kind, entry.revision, 'applied', null);
  }
}

/** Remember the source of everything that just went live (device recovery rebuilds it). */
function commitSwapsEngine(
  self: Engine,
  swapped: Partial<Record<ShaderKind, SlotEntry<unknown>>>,
): void {
  for (const kind of ['compute', 'render'] as const) {
    const rev = swapped[kind]?.revision;
    if (rev == null) continue;
    const code = self.stagedCode.get(`${kind}:${rev}`);
    if (code !== undefined) {
      if (kind === 'compute') self.lastGood.compute = code as FreeLaneSource;
      else self.lastGood.render = code as string;
    }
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

/** The lane + the orbit render pipeline on `device` (init and device restore). */
async function buildGpuStateEngine(
  self: Engine,
  device: GPUDevice,
  context: GPUCanvasContext,
  format: GPUTextureFormat,
  lane: FreeLaneSource,
  renderWgsl: string,
): Promise<{ gpu: Gpu; lane: Built<LaneGpu>; render: Built<GPURenderPipeline> }> {
  const camera = device.createBuffer({
    label: 'free particles camera',
    size: CAMERA_UNIFORM_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const gpu: Gpu = { device, context, format, free: null, camera };
  const built = await buildLaneEngine(self, device, lane, null);
  if (built.ok)
    gpu.free = createFreeParticlesGpu(device, {
      count: capacityLaneGpu(built.value),
      particles: built.value.particles,
      format: GRAPH_SCENE_FORMAT,
    });
  return { gpu, lane: built, render: await buildRenderEngine(self, gpu, renderWgsl) };
}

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
  const { epoch } = self;
  const { context, format } = configureCanvasRenderHost(self.host, canvas);
  const { gpu, lane, render } = await buildGpuStateEngine(
    self,
    device,
    context,
    format,
    self.opts.initialLane,
    self.opts.renderWgsl ?? freeRenderWgsl(),
  );
  if (self.dead) {
    if (lane.ok) disposeLaneGpu(lane.value);
    return;
  }
  // The device went during the build: `restoreEngine` installs what the new one has (or did), and
  // a build that failed on the lost device is no failure of the init.
  if (self.epoch !== epoch) {
    if (lane.ok) disposeLaneGpu(lane.value);
    if (gpu.free) disposeFreeParticlesGpu(gpu.free);
    gpu.camera.destroy();
    addGraphPassesEngine(self);
    return;
  }
  if (!lane.ok) {
    throw new Error(
      `free-particles lane failed: ${JSON.stringify(lane.messages)} ${lane.pipelineError?.message ?? ''}`,
    );
  }
  if (!render.ok) {
    disposeLaneGpu(lane.value);
    throw new Error(
      `render pipeline failed: ${JSON.stringify(render.messages)} ${render.pipelineError?.message ?? ''}`,
    );
  }
  setRevisionSlotInitial(self.slots.render, render.value);
  setRevisionSlotInitial(self.slots.compute, lane.value);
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
    // one lane step per fixed step (each with the fixed dt); none while paused
    compute: (encoder, frame) => {
      const gpu = self.gpu;
      const lane = revisionSlotCurrent(self.slots.compute)?.value;
      if (!gpu || !lane || self.freePaused) return;
      const { steps, fixedDt } = frameSteps(frame);
      const n = Math.min(steps, MAX_SIM_STEPS);
      if (n <= 0) return;
      const spawnRequest = capacityLaneGpu(lane);
      const t = self.clock.time;
      simulateLaneGpu(lane, encoder, {
        fixedDt,
        throttle: 1,
        steps: Array.from({ length: n }, (_, i) => ({
          run: true,
          time: t - (n - 1 - i) * fixedDt,
          spawnRequest,
        })),
        camera: gpu.camera,
        capture: null,
      });
      self.dispatches += n;
    },
    // the graph frame was submitted: staged applies are live, count the frame
    afterSubmit: () => afterGraphSubmitEngine(self),
    encode: (encoder, ctx) => {
      const gpu = self.gpu;
      const render = revisionSlotCurrent(self.slots.render);
      if (self.freePaused || !gpu?.free || !render || !liveLaneEngine(self)) return;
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
 * sources (what last went live, else the built-in initial lane). Particle state is re-seeded
 * (the pool died with the device); params / MIDI / revisions are untouched.
 */
async function restoreEngine(self: Engine, device: GPUDevice): Promise<void> {
  if (self.dead || !self.canvas || !self.initPromise) return;
  const { context, format } = configureCanvasRenderHost(self.host, self.canvas);
  const { gpu, lane, render } = await buildGpuStateEngine(
    self,
    device,
    context,
    format,
    self.lastGood.compute ?? self.opts.initialLane,
    self.lastGood.render ?? self.opts.renderWgsl ?? freeRenderWgsl(),
  );
  if (self.dead) {
    if (lane.ok) disposeLaneGpu(lane.value);
    return;
  }
  if (!render.ok) {
    throw new Error(
      `render pipeline failed on the new device: ${JSON.stringify(render.messages)} ${render.pipelineError?.message ?? ''}`,
    );
  }
  replaceRevisionSlotLive(self.slots.render, render.value);
  if (lane.ok) {
    const dropped = replaceRevisionSlotLive(self.slots.compute, lane.value);
    if (dropped) disposeLaneGpu(dropped.value);
  } else self.log.error('[engine] lane failed on the new device', lane.messages);
  self.gpu = gpu;
  self.lost = null;
  self.recovering = false;
  setStatusEngine(self, self.attached ? { state: 'running' } : { state: 'ready' });
  ensureLoopEngine(self); // the loss came before the first init ended: nothing started it yet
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
 * One host frame (before the graph frame): swap staged lanes / pipelines (frame boundary), keep
 * the step clock and write the draw uniform (shader `time` = real elapsed time, the host clock).
 * The graph then steps the lane once per fixed step and draws the orbit view, in one submit.
 */
function frameEngine(self: Engine, f: HostFrame): void {
  const gpu = self.gpu;
  if (!self.wantRunning || self.dead || !gpu) return;
  resizeCanvasEngine(self);
  const canvas = self.canvas!;

  // Frame boundary: swap in staged latest revisions before encoding.
  const swapped = swapAllEngine(self);
  commitSwapsEngine(self, swapped);
  self.clock = { time: f.time, fixedDt: f.fixedDt };

  // The orbit projection's aspect = the render target's (render resolution, not the canvas).
  const size = viewRenderSizeRenderHost(self.host, { width: canvas.width, height: canvas.height });
  // the acceleration globals of stage 1 (resolution, audio[8] = 0 as before, midi[16]): the
  // module's host* params (and those of any other module file), read by the next lane step
  const midi = self.midiSource?.();
  const live = liveLaneEngine(self);
  if (live) writeLaneHostParams(live.effect, { width: size.width, height: size.height, midi });
  if (gpu.free)
    writeParamsFreeParticlesGpu(gpu.free, {
      time: f.time,
      deltaTime: f.fixedDt,
      timeline: timelineClockOf(f),
      width: size.width,
      height: size.height,
      midi,
    });

  // The lane steps and the submit are the graph's (`stage1-particles.compute`, T406);
  // applies resolve in its afterSubmit.
  for (const kind of ['compute', 'render'] as const)
    self.pendingSwaps.push([kind, swapped[kind] ?? null]);
}

/** After the graph frame's submit: resolve the applies swapped in at its boundary, count it. */
function afterGraphSubmitEngine(self: Engine): void {
  const submittedAt = self.now();
  const lane = liveLaneEngine(self);
  if (lane) {
    afterSubmitLaneGpu(lane);
    countReseedsEngine(self, lane);
  }
  for (const [kind, entry] of self.pendingSwaps.splice(0)) {
    if (entry?.revision != null)
      resolveWaiterEngine(self, kind, entry.revision, 'applied', submittedAt);
  }
  countFrameEngine(self, submittedAt);
}

/** R416: the pool's re-seed counter grew since the last readback -> one more `reseeds`. */
function countReseedsEngine(self: Engine, lane: LaneGpu): void {
  const seen = self.reseedSeen;
  if (seen.pool !== lane.particles) {
    seen.pool = lane.particles;
    seen.count = 0;
  }
  const count = lane.stats.reseeded ?? 0;
  if (count <= seen.count) return;
  seen.count = count;
  if (self.reseeds === 0)
    self.log.warn('[engine] particles re-seeded (non-finite or beyond the bound)');
  self.reseeds++;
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
