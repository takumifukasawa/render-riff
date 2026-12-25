/**
 * The integrated render host (decision 0011 #2, #3, #12; T403): the ONE place that owns the
 * GPUDevice and the ONE rAF-driven frame loop of the page. Renderers are clients: the stage-1
 * Engine (free-particles simulation + orbit view) and the stage-3 view register with
 * `addClient` and are called once per rendered frame, in `order`, with a `HostFrame`.
 *
 * Time model (#12): every display tick goes through a `TimeSkipper` (render only when the target
 * interval is reached: display rate or an integer divisor); rendered frames advance a
 * `TimeAccumulator` (fixed-dt simulation steps, catch-up <= 2, the rest dropped and counted).
 * Clients read `time` / `dt` for time-based work (shaders, camera) and `steps` / `fixedDt` for
 * simulation. The host never touches a client's pipelines or targets.
 *
 * Render graph (T404, decision 0011 #10 / #13): the host owns the page's ONE `RenderGraph`.
 * Renderers add their passes (`addPass`) and their views (`addView`: a canvas + camera data);
 * after every client's `frame` the host executes the graph for the views in one encoder, each
 * view ending in the letterboxed `present` blit into its canvas, submits once and calls
 * `afterSubmit`. Views render at the render resolution (`setRenderResolution`, preset x the
 * view's scale), not at the canvas size. Graph `FrameInfo`: `time` = HostFrame time (the one
 * clock), `dt` = the simulation dt (`simDt`), `frameIndex` = HostFrame index.
 * T405 (host-graph.ts): `scene` is linear rgba16float; `encode` -> `encoded` (sRGB, canvas format)
 * -> `hud` -> `present`. T407: post (bloom -> tonemap -> grade) before `encode`; params `post`.
 *
 * Also: canvas configuration on the device (`configureCanvas`), one-shot frame callbacks in the
 * same loop (`requestFrame`, used by the capture schedulers instead of their own rAF), device-loss
 * notification. Device ownership is here only, so T411 can move the host to the output page.
 *
 * Failure modes (T410, decision 0011 #15): device loss is recovered here without an app restart:
 * a new adapter + device, the graph rebound (declarations and passes stay), then every client's
 * `onDeviceRestored` handler (ordered) rebuilds its GPU state from its last-good sources, then the
 * loop restarts (`HostStats.recovery`). The panic action (`panic.ts`: bypass / blackout) and the
 * post fallback blit (a post pass disabled by an encode throw still leaves an image) are applied in
 * `renderGraph`.
 */
import {
  timelineFieldsOf,
  timelineFieldsOfClock,
  type TimelineShaderClock,
} from '@render-riff/timeline';
import {
  RenderGraph,
  renderSize,
  type GraphJSON,
  type GraphPass,
  type GraphPassError,
  type InsertAt,
  type View,
  rebindGraph,
  createRenderGraph,
  addGraphPass,
  graphErrors,
  isGraphPassEnabled,
  resetGraphPass,
  removeGraphPass,
  getGraphPass,
  graphPasses,
  executeGraph,
  afterSubmitGraph,
  destroyGraph,
  releaseGraphView,
  graphToJSON,
  graphTimings,
  trackDevicePipelines,
  createDynRes,
  stepDynRes,
  type DynRes,
  type GraphTimings,
} from '@render-riff/render-graph';
import {
  addPostPass,
  checkPostPass,
  createPostUser,
  type PostPlace,
  type PostUser,
} from '@render-riff/render-graph/standard';
import {
  declareHostGraph,
  ENCODE_FXAA,
  ENCODE_RAW,
  GRAPH_MONITOR,
  GRAPH_OUTPUT,
  HOST_QUEUES,
  POST_FALLBACK_PASS,
  PRESENT_MONITOR,
} from './host-graph';
import { createPanic, type PanicMode, type PanicState } from './panic';
import {
  createPostParams,
  fxaaOn,
  postSettings,
  viewBloomPostSettings,
  type PostParams,
} from './post-params';
import {
  DEFAULT_RENDER_RESOLUTION,
  fitResolution,
  isRenderResolutionPreset,
  presetSize,
  type RenderResolutionPreset,
  type Size,
} from './render-resolution';
import {
  createTimeAccumulator,
  execTimeAccumulator,
  resetTimeAccumulator,
  type TimeAccumulator,
  type TimeAccumulatorOptions,
} from './time-accumulator';
import {
  createTimeSkipper,
  execTimeSkipper,
  restartTimeSkipper,
  setTimeSkipperDivisor,
  timeSkipperTargetMs,
  type TimeSkipper,
} from './time-skipper';

/** Default WebGPU limit; larger storage buffers request the adapter's limit. */
const DEFAULT_MAX_STORAGE_BINDING = 128 * 1024 * 1024;
/** Real dt clamp after a stall (seconds). */
export const MAX_FRAME_DT = 0.1;

export interface HostFrame {
  /** The rAF timestamp of this tick (ms, page clock). */
  timestamp: number;
  /** Seconds since the host's first tick (real elapsed time: shader `time`). */
  time: number;
  /** Real seconds since the previous rendered frame, clamped to MAX_FRAME_DT (first: fixedDt). */
  dt: number;
  /** Fixed simulation steps due this frame (0..maxSteps). */
  steps: number;
  /** Seconds per simulation step. */
  fixedDt: number;
  /** `steps * fixedDt`: the simulated time this frame advances. */
  simDt: number;
  /** Rendered frames before this one. */
  index: number;
  /**
   * TL09: the main director's seconds / dt (the `timelineTime` / `timelineDeltaTime` shader
   * uniforms), set by `setTimelineRenderHost`. Absent = no main director: each shader kind reads
   * its own time / dt.
   */
  timelineTime?: number;
  timelineDt?: number;
}

export interface HostClient {
  /** Lower runs first (default 0). Simulation owners go before the views that draw their state. */
  readonly order?: number;
  frame(f: HostFrame): void;
}

// Graph resource names + formats (T405: `scene` is linear rgba16float, `encoded` sRGB).
export {
  GRAPH_DEPTH,
  GRAPH_ENCODED,
  GRAPH_MONITOR,
  GRAPH_OUTPUT,
  GRAPH_SCENE,
  GRAPH_SCENE_FORMAT,
  PRESENT_MONITOR,
} from './host-graph';
import { isResting, releaseRestingView, timingsOfActiveViews } from './view-rest';

/** A view the host renders each frame: one canvas, one camera. */
export interface HostView {
  /** Unique; also the graph view name (passes select views by it). */
  readonly name: string;
  /** The canvas pixel size this frame (the view sizes its canvas itself). */
  canvasSize(): Size;
  /** The canvas texture to present into; null = skip this view this frame. */
  output(): GPUTexture | null;
  /** S1H: true = covered by another view: not drawn, `output` not called (view-rest.ts). */
  resting?(): boolean;
  /** Camera data for the passes (`ctx.view.camera`). */
  camera(): unknown;
  /**
   * Base resolution before `scale` (SC08: the scene view tab renders at the tab's aspect); read
   * after `output()` each frame. Absent / null = the render resolution preset.
   */
  resolution?(): Size | null;
  /** Per-view resolution scale (default 1). */
  readonly scale?: number;
  /**
   * T419: this view takes part in dynamic resolution (the Game view and the output window;
   * never the Scene view, user 2026-12-21).
   */
  readonly dynamicResolution?: boolean;
  /**
   * Pass names this view skips. Read every frame (V402: the scene view's Show Flags change it
   * live), so it may be a getter.
   */
  readonly exclude?: readonly string[];
  /**
   * V402: false = this view's tonemap adds no bloom term (use with `exclude` of the bloom pass).
   * Read every frame; absent = true.
   */
  bloom?(): boolean;
  /** Queues this view runs (default all; the scene view drops `post` when its post is off). */
  readonly queues?: readonly string[];
  /**
   * Rate divisor (T421, TimeSkipper style): the view renders on every n-th rendered host frame
   * (time-based, like the host's own divisor). Read every frame. Default 1.
   */
  readonly divisor?: number;
  /** A second canvas texture to present this view into (monitor window); null / absent = none. */
  monitor?(): GPUTexture | null;
  /** After the frame's submit (the canvas holds this frame: test hooks read it here). */
  afterSubmit?(): void;
}

export interface HostRenderStats {
  preset: RenderResolutionPreset;
  /** Render size per view of the last graph frame. */
  views: Array<{ name: string; width: number; height: number }>;
  /** T419a: dynamic resolution (`render.dynamicResolution`). */
  dynRes: HostDynResStats;
}

export interface HostDynResStats {
  enabled: boolean;
  /** Is the scale used for rendering? (true since T419c.) */
  applied: boolean;
  /** Controller scale per participating view (1 when off or without GPU timestamps). */
  views: Array<{ name: string; scale: number }>;
}

/**
 * T419c: the controller's scale is applied (`View.activeScale`): the standard passes honour
 * `PassContext.activeRect` (T419b), the app side (present, encode, stage-3 camera size, SDF frame
 * size) follows it (T419c). Off (`render.dynamicResolution` false) = scale 1 = unchanged picture.
 */
export const DYN_RES_APPLIED = true;
/**
 * GPU budget of one rendered frame of a view (ms): the host TimeSkipper's target interval (the
 * measured display interval x the host's rate divisor, decision 0011 #12 / #13) x the view's own
 * divisor (T419R: not a fixed 60 Hz).
 */
export function dynResBudgetMs(
  skipper: Pick<TimeSkipper, 'intervalMs' | 'divisor'>,
  viewDivisor: number,
): number {
  return timeSkipperTargetMs(skipper) * Math.max(1, viewDivisor);
}

export type RecoveryState = 'ok' | 'recovering' | 'failed';

export interface HostRecoveryStats {
  state: RecoveryState;
  /** Completed recoveries since start. */
  count: number;
  /** Device loss -> first rendered frame of the last recovery (ms); null before the first. */
  lastMs: number | null;
  /** Reason of the last loss ('destroyed', 'unknown', ...); null before the first. */
  lastReason: string | null;
}

/** Pass timings for the HUD (R404): the graph's rolling means, sent at the 4 Hz hud tick. */
export interface HostTimings {
  /** `gpu` = timestamp queries are live; `none` = only CPU encode times exist. */
  source: 'gpu' | 'none';
  /** Submit -> GPU done of a whole frame, averaged (ms); null until measured. */
  frameSpanMs: number | null;
  /** By `<view>/<pass>`. Display only: the GPU sum over-counts on TBDR GPUs. */
  passes: { name: string; gpuMs: number | null; cpuMs: number | null }[];
}

/** Plain-data copy of the graph timings (no per-frame work: called per hud tick). */
export function hostTimings(t: GraphTimings | null): HostTimings {
  if (!t) return { source: 'none', frameSpanMs: null, passes: [] };
  return {
    source: t.source,
    frameSpanMs: t.frameSpanMs,
    passes: Object.entries(t.passes).map(([name, p]) => ({
      name,
      gpuMs: p.gpuMs,
      cpuMs: p.cpuMs,
    })),
  };
}

export interface HostStats {
  ticks: number;
  rendered: number;
  skipped: number;
  steps: number;
  droppedSteps: number;
  divisor: number;
  fixedDt: number;
  render: HostRenderStats;
  recovery: HostRecoveryStats;
  /** Panic action in effect (T410). */
  panic: PanicMode;
  /** The post chain draws the fixed fallback blit (a post pass failed, or panic bypass). */
  postFallback: boolean;
  /** Graph passes disabled after a throw (until reset). */
  failedPasses: string[];
  /** Those of `failedPasses` that are only skipped (`GraphPass.optional`: user post passes). */
  skippedPasses: string[];
  /** Graph frames each view was executed in, by view name (since it was added). */
  viewFrames: Record<string, number>;
  /** Frame span + per-pass times (R404: the HUD's "GPU timings" section). */
  timings: HostTimings;
  /** C403: shader `time` of the last rendered frame (s; 0 before one; Restart sets it back). */
  time: number;
}

export interface DeviceLost {
  reason: string;
  message: string;
}

export interface RenderHostOptions extends TimeAccumulatorOptions {
  /** Defaults to navigator.gpu. Pass `undefined` explicitly for "no WebGPU". */
  gpu?: GPU;
  requestFrame?: (cb: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
  now?: () => number;
  log?: Pick<Console, 'log' | 'warn' | 'error'>;
  /** Render divisor (TimeSkipper): 1 = display rate. */
  divisor?: number;
  /** Largest storage buffer a client will bind (bytes); above 128 MiB the adapter limit is requested. */
  storageBytes?: number;
  /** Recover from device loss (default true). */
  recover?: boolean;
  /** Waits between failed recovery attempts (ms); the last one repeats. After 8 attempts: 'failed'. */
  recoverDelaysMs?: readonly number[];
  setTimeout?: (cb: () => void, ms: number) => unknown;
}

/** Restores a client's GPU state on the new device (see `onDeviceRestored`). */
export type DeviceRestoreHandler = (device: GPUDevice) => void | Promise<void>;
const MAX_RECOVERY_ATTEMPTS = 8;
export type RenderHost = {
  readonly gpuApi: GPU | undefined;
  readonly raf: (cb: FrameRequestCallback) => number;
  readonly caf: (handle: number) => void;
  readonly now: () => number;
  readonly log: Pick<Console, 'log' | 'warn' | 'error'>;
  readonly storageBytes: number;
  readonly skipper: TimeSkipper;
  readonly accumulator: TimeAccumulator;
  /** T407: the post chain's params (`bloom.*`, `tonemap.*`), read by the graph every frame. */
  readonly post: PostParams;
  /** T409: the user `grade()` slot, the full fragment pass, the LUT and their inputs. */
  readonly user: PostUser;
  /** T410: the panic action (`panic.mode`: off / bypass / blackout), read every frame. */
  readonly panic: PanicState;
  devicePromise: Promise<GPUDevice> | null;
  dev: GPUDevice | null;
  fmt: GPUTextureFormat | null;
  lostInfo: DeviceLost | null;
  disposed: boolean;
  readonly lostListeners: Set<(l: DeviceLost) => void>;
  readonly failedListeners: Set<(l: DeviceLost) => void>;
  /** F6-R1: uncaptured WebGPU errors (the web player shows them on screen). */
  readonly errorListeners: Set<(message: string) => void>;
  readonly restoreHandlers: Array<{ order: number; cb: DeviceRestoreHandler }>;
  readonly autoRecover: boolean;
  readonly recoverDelays: readonly number[];
  readonly timeout: (cb: () => void, ms: number) => unknown;
  recovering: boolean;
  recoveryStats: HostRecoveryStats;
  lostAt: number;
  awaitingFirstFrame: boolean;
  postFailed: string[];
  /** Panic mode of the last graph frame (leaving panic resets the disabled passes, R401). */
  panicPrev: PanicMode;
  readonly clients: HostClient[];
  readonly oneShots: Map<number, (t: number) => void>;
  nextOneShot: number;
  handle: number | null;
  index: number;
  /** C403: `HostFrame.time` of the last rendered frame. */
  lastTime: number;
  /** TL09: the main director clock (null = none); stamped onto every HostFrame / FrameInfo. */
  timeline: TimelineShaderClock | null;
  /** The frame whose clients are running now: a clock set by an earlier client lands on it. */
  frameInFlight: HostFrame | null;
  graph_: RenderGraph | null;
  /** Passes added before the device (and so the graph) exists, in order. */
  readonly pendingPasses: PlacedPass[];
  readonly views: HostView[];
  /** Per-view rate (TimeSkipper fed with the rendered frames' timestamps) + executed frames. */
  readonly viewRates: Map<HostView, { skipper: TimeSkipper; frames: number; lastRanIndex: number }>;
  /** Views whose monitor canvas threw last time (`monitorOf`). */
  readonly monitorFailed: WeakSet<HostView>;
  lastViews: View[];
  /**
   * F3: the graph view each registered view ran with last (one `Map.set` per ran view per frame;
   * removed with the view and on a device change: the views hold canvas textures).
   */
  readonly lastViewByName: Map<string, View>;
  preset: RenderResolutionPreset;
  /** T419a: `render.dynamicResolution` (default off) and the controller state per view. */
  dynResOn: boolean;
  readonly dynRes: Map<string, DynRes>;
  /** T419c test hook: a forced GPU ms per frame for the controller (null = the graph's timings). */
  dynResGpuMs: number | null;
  readonly passErrorListeners: Set<(e: GraphPassError) => void>;
  afterGraph: Array<() => void>;
  /** P404: runs after EVERY graph frame's submit (the Game view tab stream). */
  readonly afterEveryGraph: Set<() => void>;
  /**
   * One-shot callback at the start of the next host tick (before the clients), rAF-shaped so it
   * drops into schedulers that take a `requestFrame`. Keeps the loop alive until it ran.
   */
  readonly requestFrame: (cb: (t: number) => void) => number;
  readonly cancelFrame: (h: number) => void;
  readonly tick: (timestamp?: number) => void;
};

/** A pass and where it goes: an explicit position, or a post point (`addPostPassRenderHost`). */
type PlacedPass = { pass: GraphPass; at: InsertAt | PostPlace };

export function createRenderHost(o: RenderHostOptions = {}): RenderHost {
  const self: RenderHost = {
    gpuApi: 'gpu' in o ? o.gpu : globalThis.navigator?.gpu,
    raf: o.requestFrame ?? ((cb) => requestAnimationFrame(cb)),
    caf: o.cancelFrame ?? ((h) => cancelAnimationFrame(h)),
    now: o.now ?? (() => performance.now()),
    log: o.log ?? console,
    storageBytes: o.storageBytes ?? 0,
    skipper: createTimeSkipper({ divisor: o.divisor ?? 1 }),
    accumulator: createTimeAccumulator(o),
    post: createPostParams(),
    user: createPostUser({
      device: () => deviceRenderHost(self),
      acquire: () => acquireDeviceRenderHost(self),
    }),
    panic: createPanic(),
    devicePromise: null,
    dev: null,
    fmt: null,
    lostInfo: null,
    disposed: false,
    lostListeners: new Set<(l: DeviceLost) => void>(),
    failedListeners: new Set<(l: DeviceLost) => void>(),
    errorListeners: new Set<(message: string) => void>(),
    restoreHandlers: [],
    autoRecover: o.recover ?? true,
    recoverDelays: o.recoverDelaysMs ?? [100, 250, 500, 1000, 2000],
    timeout: o.setTimeout ?? ((cb, ms) => setTimeout(cb, ms)),
    recovering: false,
    recoveryStats: {
      state: 'ok',
      count: 0,
      lastMs: null,
      lastReason: null,
    },
    lostAt: 0,
    awaitingFirstFrame: false,
    postFailed: [],
    panicPrev: 'off',
    clients: [],
    oneShots: new Map<number, (t: number) => void>(),
    nextOneShot: 1,
    handle: null,
    index: 0,
    lastTime: 0,
    timeline: null,
    frameInFlight: null,
    graph_: null,
    pendingPasses: [],
    views: [],
    viewRates: new Map<HostView, { skipper: TimeSkipper; frames: number; lastRanIndex: number }>(),
    monitorFailed: new WeakSet(),
    lastViews: [],
    lastViewByName: new Map(),
    dynResOn: false,
    dynRes: new Map<string, DynRes>(),
    dynResGpuMs: null,
    preset: DEFAULT_RENDER_RESOLUTION,
    passErrorListeners: new Set<(e: GraphPassError) => void>(),
    afterGraph: [],
    afterEveryGraph: new Set(),
    requestFrame: (cb: (t: number) => void): number => {
      const h = self.nextOneShot++;
      self.oneShots.set(h, cb);
      ensureLoopRenderHost(self);
      return h;
    },
    cancelFrame: (h: number): void => {
      self.oneShots.delete(h);
      if (!wantsLoopRenderHost(self)) stopLoopRenderHost(self);
    },
    tick: (timestamp?: number): void => {
      self.handle = null;
      if (!wantsLoopRenderHost(self)) return;
      self.handle = self.raf(self.tick);
      const t = typeof timestamp === 'number' ? timestamp : self.now();

      if (self.oneShots.size > 0) {
        const due = [...self.oneShots.values()];
        self.oneShots.clear();
        for (const cb of due) {
          try {
            cb(t);
          } catch (e) {
            self.log.error('[host] frame callback failed', e);
          }
        }
      }
      if (self.clients.length === 0 || !deviceRenderHost(self)) {
        if (!wantsLoopRenderHost(self)) stopLoopRenderHost(self); // only one-shots kept it alive
        return;
      }

      const d = execTimeSkipper(self.skipper, t);
      if (!d) return;
      const fixedDt = self.accumulator.fixedDt;
      // First rendered frame: one nominal step, so simulation starts moving at once.
      const dt = d.first ? fixedDt : Math.min(d.dt, MAX_FRAME_DT);
      const { steps } = execTimeAccumulator(self.accumulator, dt);
      const frame: HostFrame = {
        timestamp: t,
        time: d.time,
        dt,
        steps,
        fixedDt,
        simDt: steps * fixedDt,
        index: self.index++,
        ...timelineFieldsOfClock(self.timeline),
      };
      self.lastTime = frame.time;
      self.frameInFlight = frame;
      try {
        for (const c of [...self.clients]) {
          if (!self.clients.includes(c)) continue; // removed by an earlier client this frame
          try {
            c.frame(frame);
          } catch (e) {
            self.log.error('[host] client frame failed', e);
          }
        }
      } finally {
        self.frameInFlight = null;
      }
      renderGraphRenderHost(self, frame);
    },
  };
  return self;
}

// --- device ----------------------------------------------------------------

/** The device once acquired; null before, after loss or dispose. */
export function deviceRenderHost(self: RenderHost): GPUDevice | null {
  return self.lostInfo || self.disposed ? null : self.dev;
}

/** Preferred canvas format (known once the device is acquired). */
export function formatRenderHost(self: RenderHost): GPUTextureFormat | null {
  return self.fmt;
}

export function lostRenderHost(self: RenderHost): DeviceLost | null {
  return self.lostInfo;
}

/** Idempotent: the first call requests adapter + device; later calls share the promise. */
export function acquireDeviceRenderHost(self: RenderHost): Promise<GPUDevice> {
  if (self.disposed) return Promise.reject(new Error('render host disposed'));
  self.devicePromise ??= doAcquireRenderHost(self);
  return self.devicePromise;
}

async function doAcquireRenderHost(self: RenderHost): Promise<GPUDevice> {
  const device = await requestDeviceRenderHost(self);
  if (self.disposed) {
    device.destroy();
    throw new Error('render host disposed');
  }
  bindDeviceRenderHost(self, device);
  ensureLoopRenderHost(self);
  return device;
}

/** Adapter + device (also used by recovery). */
async function requestDeviceRenderHost(self: RenderHost): Promise<GPUDevice> {
  const api = self.gpuApi;
  if (!api) throw new Error('WebGPU unavailable (navigator.gpu missing)');
  const adapter = await api.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU: no adapter');
  const requiredLimits: Record<string, number> = {};
  if (self.storageBytes > DEFAULT_MAX_STORAGE_BINDING && adapter.limits) {
    requiredLimits['maxStorageBufferBindingSize'] = adapter.limits.maxStorageBufferBindingSize;
    requiredLimits['maxBufferSize'] = adapter.limits.maxBufferSize;
  }
  // Optional: stage-3 VFX lanes time their compute passes with it (T304); absent = CPU fallback.
  const requiredFeatures: GPUFeatureName[] = adapter.features?.has('timestamp-query')
    ? ['timestamp-query']
    : [];
  return adapter.requestDevice({ requiredLimits, requiredFeatures });
}

/** Make `device` the host device: loss / error listeners, format, graph (created or rebound). */
function bindDeviceRenderHost(self: RenderHost, device: GPUDevice): void {
  void device.lost.then((info) => onLostRenderHost(self, device, info));
  device.addEventListener('uncapturederror', (e) => {
    const message = (e as GPUUncapturedErrorEvent).error.message;
    self.log.error(`[host] uncaptured WebGPU error: ${message}`);
    for (const l of [...self.errorListeners]) l(message);
  });
  self.fmt = self.gpuApi!.getPreferredCanvasFormat();
  // D401: the Frame Debugger shows each pipeline's blend / depth state (one WeakMap entry per
  // pipeline creation, nothing per frame)
  trackDevicePipelines(device);
  self.dev = device;
  // the last views hold the old device's canvas textures
  self.lastViewByName.clear();
  if (self.graph_) rebindGraph(self.graph_, device);
  else createGraphRenderHost(self, device, self.fmt);
}

/** Configure `canvas` for the host device (opaque, preferred format). Needs the device. */
export function configureCanvasRenderHost(
  self: RenderHost,
  canvas: HTMLCanvasElement,
): {
  context: GPUCanvasContext;
  format: GPUTextureFormat;
} {
  const device = deviceRenderHost(self);
  if (!device || !self.fmt) throw new Error('render host: no device');
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('WebGPU: canvas.getContext("webgpu") returned null');
  context.configure({ device, format: self.fmt, alphaMode: 'opaque' });
  return { context, format: self.fmt };
}

/** Called once when the device is lost (not on dispose). Returns unsubscribe. */
export function onDeviceLostRenderHost(self: RenderHost, cb: (l: DeviceLost) => void): () => void {
  self.lostListeners.add(cb);
  return () => void self.lostListeners.delete(cb);
}

/**
 * Called once per lost device. Without `recover: false` a new device is acquired and every
 * client restored (`recover`); until then `device` is null and the loop is stopped.
 */
function onLostRenderHost(self: RenderHost, device: GPUDevice, info: GPUDeviceLostInfo): void {
  if (self.disposed || device !== self.dev) return; // dispose() / an already replaced device
  self.log.error(`[host] device lost (${info.reason}): ${info.message}`);
  self.lostInfo = { reason: info.reason, message: info.message };
  self.recoveryStats = { ...self.recoveryStats, lastReason: info.reason };
  self.lostAt = self.now();
  stopLoopRenderHost(self);
  for (const l of [...self.lostListeners]) l(self.lostInfo);
  if (self.autoRecover) void recoverRenderHost(self);
}

/**
 * Client restore handlers run on the new device, lower `order` first (the Engine's simulation
 * state before the views that draw it). Returns unsubscribe.
 */
export function onDeviceRestoredRenderHost(
  self: RenderHost,
  cb: DeviceRestoreHandler,
  order = 0,
): () => void {
  const h = { order, cb };
  self.restoreHandlers.push(h);
  self.restoreHandlers.sort((a, b) => a.order - b.order);
  return () => {
    const i = self.restoreHandlers.indexOf(h);
    if (i >= 0) self.restoreHandlers.splice(i, 1);
  };
}

/** Test hook: lose the device on purpose (`device.destroy()`), as a driver reset would. */
export function loseDeviceForTestRenderHost(self: RenderHost): void {
  self.dev?.destroy();
}

async function recoverRenderHost(self: RenderHost): Promise<void> {
  if (self.recovering) return;
  self.recovering = true;
  self.recoveryStats = { ...self.recoveryStats, state: 'recovering' };
  for (let attempt = 0; !self.disposed; attempt++) {
    try {
      const device = await requestDeviceRenderHost(self);
      if (self.disposed) {
        device.destroy();
        return;
      }
      self.lostInfo = null;
      bindDeviceRenderHost(self, device);
      self.devicePromise = Promise.resolve(device);
      // A handler that throws fails this attempt: the next one starts on a fresh device.
      for (const h of [...self.restoreHandlers]) await h.cb(device);
      if (self.lostInfo) {
        attempt = -1; // lost again while restoring: start over
        continue;
      }
      self.recovering = false;
      self.awaitingFirstFrame = true;
      self.recoveryStats = { ...self.recoveryStats, state: 'ok' };
      self.log.log('[host] device recovered; waiting for the first frame');
      ensureLoopRenderHost(self);
      return;
    } catch (e) {
      self.log.error(`[host] device recovery attempt ${attempt + 1} failed`, e);
      // drop the half-restored device (its loss must not start another recovery)
      const bad = self.dev;
      if (bad && !self.lostInfo) {
        self.dev = null;
        bad.destroy();
      }
      if (attempt + 1 >= MAX_RECOVERY_ATTEMPTS) break;
      const wait = self.recoverDelays[Math.min(attempt, self.recoverDelays.length - 1)] ?? 500;
      await new Promise<void>((r) => void self.timeout(r, wait));
    }
  }
  self.recovering = false;
  if (self.disposed) return;
  self.recoveryStats = { ...self.recoveryStats, state: 'failed' };
  const lost = self.lostInfo ?? { reason: 'unknown', message: 'device recovery failed' };
  for (const l of [...self.failedListeners]) l(lost);
}

/** F6-R1: an uncaptured WebGPU error on the host device (e.g. WGSL / pipeline). Returns unsubscribe. */
export function onUncapturedErrorRenderHost(
  self: RenderHost,
  cb: (message: string) => void,
): () => void {
  self.errorListeners.add(cb);
  return () => void self.errorListeners.delete(cb);
}

/** Recovery gave up (after the retries): the host stays dead. Returns unsubscribe. */
export function onRecoveryFailedRenderHost(
  self: RenderHost,
  cb: (l: DeviceLost) => void,
): () => void {
  self.failedListeners.add(cb);
  return () => void self.failedListeners.delete(cb);
}

export function disposeRenderHost(self: RenderHost): void {
  if (self.disposed) return;
  self.disposed = true;
  stopLoopRenderHost(self);
  self.clients.length = 0;
  self.oneShots.clear();
  if (self.graph_) destroyGraph(self.graph_);
  self.graph_ = null;
  self.views.length = 0;
  self.lastViewByName.clear();
  self.dev?.destroy();
  self.dev = null;
}

// --- render graph ----------------------------------------------------------

function createGraphRenderHost(
  self: RenderHost,
  device: GPUDevice,
  format: GPUTextureFormat,
): void {
  const g = createRenderGraph({
    device,
    queues: HOST_QUEUES,
    log: self.log,
    onError: (e) => {
      for (const l of [...self.passErrorListeners]) l(e);
    },
  });
  // T405 / T407: linear HDR `scene` -> post (bloom, tonemap, grade) -> `encode` (sRGB, canvas
  // format) -> `hud` -> `present`.
  declareHostGraph(
    g,
    format,
    viewBloomPostSettings(
      postSettings(self.post),
      (view) => self.views.find((v) => v.name === view)?.bloom?.() !== false,
    ),
    self.user,
    () => fallbackActiveRenderHost(self),
  );
  for (const p of self.pendingPasses.splice(0)) insertPass(g, p);
  self.graph_ = g;
}

/**
 * Does the post chain draw the fixed fallback blit this frame: panic bypass, or a post pass was
 * disabled after an encode throw (`failedPasses`), so the chain still leaves an image.
 */
function fallbackActiveRenderHost(self: RenderHost): boolean {
  return self.panic.mode() === 'bypass' || self.postFailed.length > 0;
}

/** Passes disabled after a throw (until `resetFailedPasses`). */
export function failedPassesRenderHost(self: RenderHost): string[] {
  return (self.graph_ ? graphErrors(self.graph_) : []).filter((e) => e.disabled).map((e) => e.pass);
}

function failures(self: RenderHost): Pick<HostStats, 'failedPasses' | 'skippedPasses'> {
  const failedPasses = failedPassesRenderHost(self);
  const optional = (name: string) => getGraphPass(self.graph_!, name)?.optional === true;
  return { failedPasses, skippedPasses: failedPasses.filter(optional) };
}

/**
 * TL09: set the main director's clock (`timelineTime` / `timelineDeltaTime` of every user shader
 * kind): its seconds and the seconds this frame advances it. `null` = no main director; each kind
 * then reads its own time / dt. The timeline runtime (TL08) calls it once per frame from a client
 * of low `order`: the frame being dispatched and every later frame carry it until it is changed.
 */
export function setTimelineRenderHost(self: RenderHost, clock: TimelineShaderClock | null): void {
  self.timeline = clock ? { time: clock.time, dt: clock.dt } : null;
  const f = self.frameInFlight;
  if (!f) return;
  delete f.timelineTime;
  delete f.timelineDt;
  Object.assign(f, timelineFieldsOfClock(self.timeline));
}

/**
 * C403 Restart: shader `time` (HostFrame.time, the one clock of the Engine and every view) is 0 on
 * the next tick and the step accumulator's leftover is dropped. Not a first tick: the frame's real
 * dt and the render cadence continue, so the restart costs no frame.
 */
export function restartClockRenderHost(self: RenderHost): void {
  restartTimeSkipper(self.skipper);
  resetTimeAccumulator(self.accumulator);
}

/**
 * Give every pass disabled by a throw another try (the fix was applied / the operator asked).
 * Called by the engine service after every successful apply, and by the host itself on the first
 * graph frame after the panic action went back to `off` (R401).
 */
export function resetFailedPassesRenderHost(self: RenderHost): void {
  const g = self.graph_;
  if (g) for (const e of graphErrors(g)) if (e.disabled) resetGraphPass(g, e.pass);
}

/** The page's render graph (null before the device). */
export function graphRenderHost(self: RenderHost): RenderGraph | null {
  return self.graph_;
}

/**
 * Add a pass to the graph (queued until the device exists; order is kept). Without a position
 * it goes to the end of its queue group, so always before the final `present`. Returns a remover
 * (which also destroys the pass).
 */
export function addPassRenderHost(
  self: RenderHost,
  pass: GraphPass,
  at: InsertAt = {},
): () => void {
  return placePassRenderHost(self, { pass, at });
}

/**
 * Add a user post pass (G5; `createUserPostPass` or any pass of queue `post`) at an insertion
 * point of the post chain, ordered by priority with the others there (render-graph user-post.ts).
 * When it throws only it is skipped; the panic bypass removes it. Queued like `addPassRenderHost`;
 * same remover.
 */
export function addPostPassRenderHost(
  self: RenderHost,
  o: PostPlace & { pass: GraphPass },
): () => void {
  const at = { point: o.point, priority: o.priority };
  checkPostPass(o.pass, at); // now, not when the device arrives
  return placePassRenderHost(self, { pass: o.pass, at });
}

function insertPass(g: RenderGraph, { pass, at }: PlacedPass): void {
  if ('point' in at) addPostPass(g, { ...at, pass });
  else addGraphPass(g, pass, at);
}

function placePassRenderHost(self: RenderHost, placed: PlacedPass): () => void {
  const { pass } = placed;
  if (self.graph_) insertPass(self.graph_, placed);
  else {
    if (self.pendingPasses.some((p) => p.pass.name === pass.name))
      throw new Error(`duplicate pass ${pass.name}`);
    self.pendingPasses.push(placed);
  }
  return () => {
    const i = self.pendingPasses.findIndex((p) => p.pass === pass);
    if (i >= 0) self.pendingPasses.splice(i, 1)[0]!.pass.destroy?.();
    else if (self.graph_ && getGraphPass(self.graph_, pass.name) === pass)
      removeGraphPass(self.graph_, pass.name);
  };
}

/** Render `v` every frame from now on. Returns a remover (which frees the view's targets). */
export function addViewRenderHost(self: RenderHost, v: HostView): () => void {
  if (self.views.some((x) => x.name === v.name)) throw new Error(`duplicate view ${v.name}`);
  self.views.push(v);
  self.viewRates.set(v, {
    skipper: createTimeSkipper({ divisor: v.divisor ?? 1 }),
    frames: 0,
    lastRanIndex: -Infinity,
  });
  return () => {
    const i = self.views.indexOf(v);
    if (i < 0) return;
    self.views.splice(i, 1);
    self.viewRates.delete(v);
    if (self.graph_) releaseGraphView(self.graph_, v.name);
    self.lastViews = self.lastViews.filter((x) => x.name !== v.name);
    self.lastViewByName.delete(v.name);
    self.dynRes.delete(v.name);
  };
}

/** A graph pass failed (once per distinct pass / phase / message). Returns unsubscribe. */
export function onPassErrorRenderHost(
  self: RenderHost,
  cb: (e: GraphPassError) => void,
): () => void {
  self.passErrorListeners.add(cb);
  return () => void self.passErrorListeners.delete(cb);
}

export function renderResolutionRenderHost(self: RenderHost): RenderResolutionPreset {
  return self.preset;
}

/**
 * The explicit resolution change (#13): the next frame renders at the new size, so each
 * view's targets are reallocated once. Window resizes never reallocate a fixed preset.
 */
export function setRenderResolutionRenderHost(self: RenderHost, p: RenderResolutionPreset): void {
  if (!isRenderResolutionPreset(p)) throw new Error(`unknown render resolution ${String(p)}`);
  self.preset = p;
}

export function dynamicResolutionRenderHost(self: RenderHost): boolean {
  return self.dynResOn;
}

/** `render.dynamicResolution` (T419a). Off drops every controller back to 1.0. */
export function setDynamicResolutionRenderHost(self: RenderHost, on: boolean): void {
  self.dynResOn = on;
  if (!on) self.dynRes.clear();
}

/** T419c test hook: force the GPU ms the controller sees (null = the graph's GPU timings). */
export function setDynResGpuMsForTestRenderHost(self: RenderHost, ms: number | null): void {
  self.dynResGpuMs = ms;
}

/**
 * The `View.activeScale` of view `name` this frame (1 = full; the Scene view and every view while
 * `render.dynamicResolution` is off). Frame clients read it in their tick, before the graph frame
 * (the stage-3 camera's output size, the SDF frame size): the controller steps only after the
 * views of the frame took this value, so the tick and the graph agree.
 */
export function dynResScaleRenderHost(self: RenderHost, name: string): number {
  if (!DYN_RES_APPLIED || !self.dynResOn) return 1;
  return self.dynRes.get(name)?.scale ?? 1;
}

/**
 * The scale a participating view renders at this frame (the controller's current value), then
 * one controller step with the last GPU frame time: the new scale applies from the next frame.
 */
function stepDynResRenderHost(self: RenderHost, v: HostView): number {
  if (!v.dynamicResolution || !self.dynResOn) {
    self.dynRes.delete(v.name);
    return 1;
  }
  const scale = dynResScaleRenderHost(self, v.name);
  const t = self.graph_ ? graphTimings(self.graph_) : null;
  const gpuMs = self.dynResGpuMs ?? (t && t.source === 'gpu' ? t.frameSpanMs : null);
  const next = stepDynRes(
    self.dynRes.get(v.name) ?? createDynRes(),
    gpuMs,
    dynResBudgetMs(self.skipper, v.divisor ?? 1),
  );
  self.dynRes.set(v.name, next);
  return scale;
}

/** Render size of a view with this canvas pixel size and scale (preset x scale). */
export function viewRenderSizeRenderHost(self: RenderHost, canvas: Size, scale = 1): Size {
  return renderSize({ resolution: presetSize(self.preset, canvas), scale });
}

/**
 * SC08: the base resolution of a view of `target`'s aspect under the current preset (fitted into
 * the preset's size; `native` = the target itself), and its render size at `scale`.
 */
export function fitViewResolutionRenderHost(
  self: RenderHost,
  target: Size,
  scale = 1,
): { resolution: Size; render: Size } {
  const resolution = fitResolution(target, presetSize(self.preset, target));
  return { resolution, render: renderSize({ resolution, scale }) };
}

/** Graph JSON for the views of the last frame (stage 5 E3, test hooks). */
export function graphJSONRenderHost(self: RenderHost): GraphJSON | null {
  return self.graph_ ? graphToJSON(self.graph_, self.lastViews) : null;
}

/** The view's monitor canvas. One that throws costs the monitor only: said once until it works again. */
function monitorOf(self: RenderHost, v: HostView): GPUTexture | null {
  try {
    const monitor = v.monitor?.() ?? null;
    self.monitorFailed.delete(v);
    return monitor;
  } catch (e) {
    if (!self.monitorFailed.has(v)) self.log.error(`[host] monitor of view ${v.name} failed`, e);
    self.monitorFailed.add(v);
    return null;
  }
}

function renderGraphRenderHost(self: RenderHost, f: HostFrame): void {
  const g = self.graph_;
  const device = deviceRenderHost(self);
  if (!g || !device || self.views.length === 0) return;
  const ran: HostView[] = [];
  const views: View[] = [];
  // the FXAA encode may stand in for `encode` only while it can draw (#15: else the plain encode)
  const fxaaUsable =
    self.panic.mode() !== 'bypass' &&
    isGraphPassEnabled(g, ENCODE_FXAA) &&
    !graphErrors(g).some((e) => e.disabled && e.pass === ENCODE_FXAA);
  const add = (v: HostView) => {
    try {
      if (!viewDueRenderHost(self, v, f.timestamp)) return;
      const output = v.output();
      if (!output) return;
      const monitor = monitorOf(self, v);
      // one encode per view: from `graded` (post on) or from `scene` (the view skips `post`)
      const postOn = !v.queues || v.queues.includes('post');
      // T420: with `aa.fxaa` on (and the post chain running, the FXAA pass not failed, no panic
      // bypass) the fused FXAA + encode replaces `encode`; off it never runs (no extra cost).
      const fxaa = postOn && fxaaOn(self.post) && fxaaUsable;
      const exclude = [
        ...(v.exclude ?? []),
        ...(postOn ? [ENCODE_RAW, fxaa ? 'encode' : ENCODE_FXAA] : ['encode', ENCODE_FXAA]),
        ...(monitor ? [] : [PRESENT_MONITOR]),
      ];
      views.push({
        name: v.name,
        camera: v.camera(),
        resolution: v.resolution?.() ?? presetSize(self.preset, v.canvasSize()),
        scale: v.scale ?? 1,
        activeScale: stepDynResRenderHost(self, v),
        exclude,
        queues: v.queues,
        external: monitor
          ? { [GRAPH_OUTPUT]: output, [GRAPH_MONITOR]: monitor }
          : { [GRAPH_OUTPUT]: output },
      });
      ran.push(v);
      const rate = self.viewRates.get(v)!;
      rate.frames++;
      rate.lastRanIndex = f.index;
    } catch (e) {
      self.log.error(`[host] view ${v.name} failed`, e);
    }
  };
  const resting: HostView[] = [];
  for (const v of [...self.views]) {
    if (isResting(v)) resting.push(v);
    else add(v);
  }
  // S1H: a resting view frees its targets, or stands in when nothing else draws (view-rest.ts)
  for (const v of resting) {
    if (views.length > 0) releaseRestingView(self, v.name);
    else add(v);
  }
  if (views.length === 0) return;
  self.lastViews = views;
  for (const v of views) self.lastViewByName.set(v.name, v);
  const mode = self.panic.mode();
  if (mode === 'off' && self.panicPrev !== 'off') resetFailedPassesRenderHost(self);
  self.panicPrev = mode;
  // The post chain failed (a pass disabled by a throw): the fallback blit stands in for it. An
  // `optional` pass (a user post pass) is only skipped: the chain is complete without it.
  self.postFailed = graphErrors(g)
    .filter((e) => {
      const p = getGraphPass(g, e.pass);
      return e.disabled && p?.queue === 'post' && !p.optional && e.pass !== POST_FALLBACK_PASS;
    })
    .map((e) => e.pass);
  if (mode === 'bypass') {
    // Skip the post chain and the user passes; the fallback blit then feeds `encode` the scene.
    const skip = graphPasses(g)
      .filter((p) => (p.queue === 'post' && p.name !== POST_FALLBACK_PASS) || p.user)
      .map((p) => p.name);
    for (const v of views) v.exclude = [...(v.exclude ?? []), ...skip];
  }
  try {
    const encoder = device.createCommandEncoder({ label: 'host graph' });
    // ONE encoder, ONE submit per frame: the compute nodes (VFX lanes, field, the stage-1
    // free-particles simulation) record their fixed steps first, then every view draws.
    executeGraph(g, encoder, views, {
      time: f.time,
      dt: f.simDt,
      frameIndex: f.index,
      steps: f.steps,
      fixedDt: f.fixedDt,
      ...timelineFieldsOf(f),
    });
    if (mode === 'blackout') blackoutOutputs(encoder, views);
    device.queue.submit([encoder.finish()]);
    afterSubmitGraph(g, device.queue);
    if (self.awaitingFirstFrame) {
      self.awaitingFirstFrame = false;
      const ms = self.now() - self.lostAt;
      self.recoveryStats = {
        ...self.recoveryStats,
        count: self.recoveryStats.count + 1,
        lastMs: ms,
      };
      self.log.log(`[host] first frame after device loss: ${ms.toFixed(0)} ms`);
    }
  } catch (e) {
    // e.g. finish() on an encoder a failed pass left half-recorded: skip the frame, keep looping
    self.log.error('[host] graph frame failed', e);
  }
  for (const v of ran) {
    try {
      v.afterSubmit?.();
    } catch (e) {
      self.log.error(`[host] view ${v.name} afterSubmit failed`, e);
    }
  }
  for (const cb of [...self.afterEveryGraph]) {
    try {
      cb();
    } catch (e) {
      self.log.error('[host] after-graph listener failed', e);
    }
  }
  for (const cb of self.afterGraph.splice(0)) {
    try {
      cb();
    } catch (e) {
      self.log.error('[host] after-graph callback failed', e);
    }
  }
}

/** Rate divisor of a view: is it due on this rendered frame? (divisor 1: always) */
function viewDueRenderHost(self: RenderHost, v: HostView, timestamp: number): boolean {
  const r = self.viewRates.get(v);
  if (!r) return false;
  const n = v.divisor ?? 1;
  if (r.skipper.divisor !== n) setTimeSkipperDivisor(r.skipper, n);
  return execTimeSkipper(r.skipper, timestamp) !== null;
}

/**
 * One-shot: runs right after the next graph frame's submit, in the same task (the canvases hold
 * that frame; a debug-tap readback started here reads that frame). Test hooks / probes.
 */
export function afterNextGraphFrameRenderHost(self: RenderHost, cb: () => void): void {
  self.afterGraph.push(cb);
}

/**
 * P404: `cb` right after EVERY graph frame's submit, in the same task (the canvases hold that
 * frame: the Game view tab snapshots the output canvas there). Returns the remover.
 */
export function onEveryGraphFrameRenderHost(self: RenderHost, cb: () => void): () => void {
  self.afterEveryGraph.add(cb);
  return () => void self.afterEveryGraph.delete(cb);
}

// --- loop ------------------------------------------------------------------

/** Register a client; returns its removal function. The loop runs while a client is present. */
export function addClientRenderHost(self: RenderHost, c: HostClient): () => void {
  if (!self.clients.includes(c)) {
    self.clients.push(c);
    // stable: equal orders keep registration order
    self.clients.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }
  ensureLoopRenderHost(self);
  return () => removeClientRenderHost(self, c);
}

export function removeClientRenderHost(self: RenderHost, c: HostClient): void {
  const i = self.clients.indexOf(c);
  if (i >= 0) self.clients.splice(i, 1);
  if (!wantsLoopRenderHost(self)) stopLoopRenderHost(self);
}

export function statsRenderHost(self: RenderHost): HostStats {
  return {
    ticks: self.skipper.ticks,
    rendered: self.skipper.rendered,
    skipped: self.skipper.skipped,
    steps: self.accumulator.totalSteps,
    droppedSteps: self.accumulator.droppedSteps,
    divisor: self.skipper.divisor,
    fixedDt: self.accumulator.fixedDt,
    render: {
      preset: self.preset,
      views: self.lastViews.map((v) => ({ name: v.name, ...renderSize(v) })),
      dynRes: {
        enabled: self.dynResOn,
        applied: DYN_RES_APPLIED,
        views: [...self.dynRes].map(([name, s]) => ({ name, scale: s.scale })),
      },
    },
    recovery: { ...self.recoveryStats },
    panic: self.panic.mode(),
    postFallback: fallbackActiveRenderHost(self),
    ...failures(self),
    viewFrames: Object.fromEntries(self.views.map((v) => [v.name, self.viewRates.get(v)!.frames])),
    timings: timingsOfActiveViews(
      hostTimings(self.graph_ ? graphTimings(self.graph_) : null),
      self.views,
      self.graph_ ? graphPasses(self.graph_) : [],
    ),
    time: self.lastTime,
  };
}

function wantsLoopRenderHost(self: RenderHost): boolean {
  if (self.disposed || self.lostInfo || self.recovering) return false;
  return self.oneShots.size > 0 || (self.clients.length > 0 && self.dev !== null);
}

function ensureLoopRenderHost(self: RenderHost): void {
  if (self.handle !== null || !wantsLoopRenderHost(self)) return;
  self.handle = self.raf(self.tick);
}

function stopLoopRenderHost(self: RenderHost): void {
  if (self.handle !== null) self.caf(self.handle);
  self.handle = null;
}

/** Panic blackout: clear every view's output to opaque black after the graph drew into it. */
function blackoutOutputs(encoder: GPUCommandEncoder, views: readonly View[]): void {
  for (const v of views) {
    // the view's canvas and, when open, its monitor window canvas
    for (const key of [GRAPH_OUTPUT, GRAPH_MONITOR]) {
      const out = v.external?.[key];
      if (!out) continue;
      encoder
        .beginRenderPass({
          label: 'panic blackout',
          colorAttachments: [
            {
              view: out.createView(),
              loadOp: 'clear',
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
              storeOp: 'store',
            },
          ],
        })
        .end();
    }
  }
}
