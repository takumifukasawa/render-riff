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
  resetGraphPass,
  removeGraphPass,
  getGraphPass,
  graphPasses,
  executeGraph,
  afterSubmitGraph,
  destroyGraph,
  releaseGraphView,
  graphToJSON,
} from '@render-riff/render-graph';
import { createPostUser, type PostUser } from '@render-riff/render-graph/standard';
import {
  declareHostGraph,
  ENCODE_RAW,
  GRAPH_MONITOR,
  GRAPH_OUTPUT,
  HOST_QUEUES,
  POST_FALLBACK_PASS,
  PRESENT_MONITOR,
} from './host-graph';
import { createPanic, type PanicMode } from './panic';
import { createPostParams, postSettings, type PostParams } from './post-params';
import {
  DEFAULT_RENDER_RESOLUTION,
  isRenderResolutionPreset,
  presetSize,
  type RenderResolutionPreset,
  type Size,
} from './render-resolution';
import {
  createTimeAccumulator,
  execTimeAccumulator,
  type TimeAccumulator,
  type TimeAccumulatorOptions,
} from './time-accumulator';
import {
  createTimeSkipper,
  execTimeSkipper,
  setTimeSkipperDivisor,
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

/** A view the host renders each frame: one canvas, one camera. */
export interface HostView {
  /** Unique; also the graph view name (passes select views by it). */
  readonly name: string;
  /** The canvas pixel size this frame (the view sizes its canvas itself). */
  canvasSize(): Size;
  /** The canvas texture to present into; null = skip this view this frame. */
  output(): GPUTexture | null;
  /** Camera data for the passes (`ctx.view.camera`). */
  camera(): unknown;
  /** Per-view resolution scale (default 1). */
  readonly scale?: number;
  /** Pass names this view skips. */
  readonly exclude?: readonly string[];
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
  /** Graph frames each view was executed in, by view name (since it was added). */
  viewFrames: Record<string, number>;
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

export class RenderHost {
  private readonly gpuApi: GPU | undefined;
  private readonly raf: (cb: FrameRequestCallback) => number;
  private readonly caf: (handle: number) => void;
  private readonly now: () => number;
  private readonly log: Pick<Console, 'log' | 'warn' | 'error'>;
  private readonly storageBytes: number;
  readonly skipper: TimeSkipper;
  readonly accumulator: TimeAccumulator;
  /** T407: the post chain's params (`bloom.*`, `tonemap.*`), read by the graph every frame. */
  readonly post: PostParams = createPostParams();
  /** T409: the user `grade()` slot, the full fragment pass, the LUT and their inputs. */
  readonly user: PostUser = createPostUser({
    device: () => this.device,
    acquire: () => this.acquireDevice(),
  });
  /** T410: the panic action (`panic.mode`: off / bypass / blackout), read every frame. */
  readonly panic = createPanic();

  private devicePromise: Promise<GPUDevice> | null = null;
  private dev: GPUDevice | null = null;
  private fmt: GPUTextureFormat | null = null;
  private lostInfo: DeviceLost | null = null;
  private disposed = false;
  private readonly lostListeners = new Set<(l: DeviceLost) => void>();
  private readonly failedListeners = new Set<(l: DeviceLost) => void>();
  private readonly restoreHandlers: Array<{ order: number; cb: DeviceRestoreHandler }> = [];
  private readonly autoRecover: boolean;
  private readonly recoverDelays: readonly number[];
  private readonly timeout: (cb: () => void, ms: number) => unknown;
  private recovering = false;
  private recoveryStats: HostRecoveryStats = {
    state: 'ok',
    count: 0,
    lastMs: null,
    lastReason: null,
  };
  private lostAt = 0;
  private awaitingFirstFrame = false;
  private postFailed: string[] = [];

  private readonly clients: HostClient[] = [];
  private readonly oneShots = new Map<number, (t: number) => void>();
  private nextOneShot = 1;
  private handle: number | null = null;
  private index = 0;

  private graph_: RenderGraph | null = null;
  /** Passes added before the device (and so the graph) exists, in order. */
  private readonly pendingPasses: Array<{ pass: GraphPass; at: InsertAt }> = [];
  private readonly views: HostView[] = [];
  /** Per-view rate (TimeSkipper fed with the rendered frames' timestamps) + executed frames. */
  private readonly viewRates = new Map<HostView, { skipper: TimeSkipper; frames: number }>();
  private lastViews: View[] = [];
  private preset: RenderResolutionPreset = DEFAULT_RENDER_RESOLUTION;
  private readonly passErrorListeners = new Set<(e: GraphPassError) => void>();
  private afterGraph: Array<() => void> = [];

  constructor(o: RenderHostOptions = {}) {
    this.gpuApi = 'gpu' in o ? o.gpu : globalThis.navigator?.gpu;
    this.raf = o.requestFrame ?? ((cb) => requestAnimationFrame(cb));
    this.caf = o.cancelFrame ?? ((h) => cancelAnimationFrame(h));
    this.now = o.now ?? (() => performance.now());
    this.log = o.log ?? console;
    this.storageBytes = o.storageBytes ?? 0;
    this.autoRecover = o.recover ?? true;
    this.recoverDelays = o.recoverDelaysMs ?? [100, 250, 500, 1000, 2000];
    this.timeout = o.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
    this.skipper = createTimeSkipper({ divisor: o.divisor ?? 1 });
    this.accumulator = createTimeAccumulator(o);
  }

  // --- device ----------------------------------------------------------------

  /** The device once acquired; null before, after loss or dispose. */
  get device(): GPUDevice | null {
    return this.lostInfo || this.disposed ? null : this.dev;
  }

  /** Preferred canvas format (known once the device is acquired). */
  get format(): GPUTextureFormat | null {
    return this.fmt;
  }

  get lost(): DeviceLost | null {
    return this.lostInfo;
  }

  /** Idempotent: the first call requests adapter + device; later calls share the promise. */
  acquireDevice(): Promise<GPUDevice> {
    if (this.disposed) return Promise.reject(new Error('render host disposed'));
    this.devicePromise ??= this.doAcquire();
    return this.devicePromise;
  }

  private async doAcquire(): Promise<GPUDevice> {
    const device = await this.requestDevice();
    if (this.disposed) {
      device.destroy();
      throw new Error('render host disposed');
    }
    this.bindDevice(device);
    this.ensureLoop();
    return device;
  }

  /** Adapter + device (also used by recovery). */
  private async requestDevice(): Promise<GPUDevice> {
    const api = this.gpuApi;
    if (!api) throw new Error('WebGPU unavailable (navigator.gpu missing)');
    const adapter = await api.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('WebGPU: no adapter');
    const requiredLimits: Record<string, number> = {};
    if (this.storageBytes > DEFAULT_MAX_STORAGE_BINDING && adapter.limits) {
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
  private bindDevice(device: GPUDevice): void {
    void device.lost.then((info) => this.onLost(device, info));
    device.addEventListener('uncapturederror', (e) => {
      this.log.error(
        `[host] uncaptured WebGPU error: ${(e as GPUUncapturedErrorEvent).error.message}`,
      );
    });
    this.fmt = this.gpuApi!.getPreferredCanvasFormat();
    this.dev = device;
    if (this.graph_) rebindGraph(this.graph_, device);
    else this.createGraph(device, this.fmt);
  }

  /** Configure `canvas` for the host device (opaque, preferred format). Needs the device. */
  configureCanvas(canvas: HTMLCanvasElement): {
    context: GPUCanvasContext;
    format: GPUTextureFormat;
  } {
    const device = this.device;
    if (!device || !this.fmt) throw new Error('render host: no device');
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('WebGPU: canvas.getContext("webgpu") returned null');
    context.configure({ device, format: this.fmt, alphaMode: 'opaque' });
    return { context, format: this.fmt };
  }

  /** Called once when the device is lost (not on dispose). Returns unsubscribe. */
  onDeviceLost(cb: (l: DeviceLost) => void): () => void {
    this.lostListeners.add(cb);
    return () => void this.lostListeners.delete(cb);
  }

  /**
   * Called once per lost device. Without `recover: false` a new device is acquired and every
   * client restored (`recover`); until then `device` is null and the loop is stopped.
   */
  private onLost(device: GPUDevice, info: GPUDeviceLostInfo): void {
    if (this.disposed || device !== this.dev) return; // dispose() / an already replaced device
    this.log.error(`[host] device lost (${info.reason}): ${info.message}`);
    this.lostInfo = { reason: info.reason, message: info.message };
    this.recoveryStats = { ...this.recoveryStats, lastReason: info.reason };
    this.lostAt = this.now();
    this.stopLoop();
    for (const l of [...this.lostListeners]) l(this.lostInfo);
    if (this.autoRecover) void this.recover();
  }

  /**
   * Client restore handlers run on the new device, lower `order` first (the Engine's simulation
   * state before the views that draw it). Returns unsubscribe.
   */
  onDeviceRestored(cb: DeviceRestoreHandler, order = 0): () => void {
    const h = { order, cb };
    this.restoreHandlers.push(h);
    this.restoreHandlers.sort((a, b) => a.order - b.order);
    return () => {
      const i = this.restoreHandlers.indexOf(h);
      if (i >= 0) this.restoreHandlers.splice(i, 1);
    };
  }

  /** Test hook: lose the device on purpose (`device.destroy()`), as a driver reset would. */
  loseDeviceForTest(): void {
    this.dev?.destroy();
  }

  private async recover(): Promise<void> {
    if (this.recovering) return;
    this.recovering = true;
    this.recoveryStats = { ...this.recoveryStats, state: 'recovering' };
    for (let attempt = 0; !this.disposed; attempt++) {
      try {
        const device = await this.requestDevice();
        if (this.disposed) {
          device.destroy();
          return;
        }
        this.lostInfo = null;
        this.bindDevice(device);
        this.devicePromise = Promise.resolve(device);
        // A handler that throws fails this attempt: the next one starts on a fresh device.
        for (const h of [...this.restoreHandlers]) await h.cb(device);
        if (this.lostInfo) {
          attempt = -1; // lost again while restoring: start over
          continue;
        }
        this.recovering = false;
        this.awaitingFirstFrame = true;
        this.recoveryStats = { ...this.recoveryStats, state: 'ok' };
        this.log.log('[host] device recovered; waiting for the first frame');
        this.ensureLoop();
        return;
      } catch (e) {
        this.log.error(`[host] device recovery attempt ${attempt + 1} failed`, e);
        // drop the half-restored device (its loss must not start another recovery)
        const bad = this.dev;
        if (bad && !this.lostInfo) {
          this.dev = null;
          bad.destroy();
        }
        if (attempt + 1 >= MAX_RECOVERY_ATTEMPTS) break;
        const wait = this.recoverDelays[Math.min(attempt, this.recoverDelays.length - 1)] ?? 500;
        await new Promise<void>((r) => void this.timeout(r, wait));
      }
    }
    this.recovering = false;
    if (this.disposed) return;
    this.recoveryStats = { ...this.recoveryStats, state: 'failed' };
    const lost = this.lostInfo ?? { reason: 'unknown', message: 'device recovery failed' };
    for (const l of [...this.failedListeners]) l(lost);
  }

  /** Recovery gave up (after the retries): the host stays dead. Returns unsubscribe. */
  onRecoveryFailed(cb: (l: DeviceLost) => void): () => void {
    this.failedListeners.add(cb);
    return () => void this.failedListeners.delete(cb);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopLoop();
    this.clients.length = 0;
    this.oneShots.clear();
    if (this.graph_) destroyGraph(this.graph_);
    this.graph_ = null;
    this.views.length = 0;
    this.dev?.destroy();
    this.dev = null;
  }

  // --- render graph ----------------------------------------------------------

  private createGraph(device: GPUDevice, format: GPUTextureFormat): void {
    const g = createRenderGraph({
      device,
      queues: HOST_QUEUES,
      log: this.log,
      onError: (e) => {
        for (const l of [...this.passErrorListeners]) l(e);
      },
    });
    // T405 / T407: linear HDR `scene` -> post (bloom, tonemap, grade) -> `encode` (sRGB, canvas
    // format) -> `hud` -> `present`.
    declareHostGraph(g, format, postSettings(this.post), this.user, () => this.fallbackActive());
    for (const { pass, at } of this.pendingPasses.splice(0)) addGraphPass(g, pass, at);
    this.graph_ = g;
  }

  /**
   * Does the post chain draw the fixed fallback blit this frame: panic bypass, or a post pass was
   * disabled after an encode throw (`failedPasses`), so the chain still leaves an image.
   */
  private fallbackActive(): boolean {
    return this.panic.mode() === 'bypass' || this.postFailed.length > 0;
  }

  /** Passes disabled after a throw (until `resetFailedPasses`). */
  failedPasses(): string[] {
    return (this.graph_ ? graphErrors(this.graph_) : [])
      .filter((e) => e.disabled)
      .map((e) => e.pass);
  }

  /** Give every pass disabled by a throw another try (the fix was applied / the operator asked). */
  resetFailedPasses(): void {
    const g = this.graph_;
    if (g) for (const e of graphErrors(g)) if (e.disabled) resetGraphPass(g, e.pass);
  }

  /** The page's render graph (null before the device). */
  get graph(): RenderGraph | null {
    return this.graph_;
  }

  /**
   * Add a pass to the graph (queued until the device exists; order is kept). Without a position
   * it goes to the end of its queue group, so always before the final `present`. Returns a remover
   * (which also destroys the pass).
   */
  addPass(pass: GraphPass, at: InsertAt = {}): () => void {
    if (this.graph_) addGraphPass(this.graph_, pass, at);
    else {
      if (this.pendingPasses.some((p) => p.pass.name === pass.name))
        throw new Error(`duplicate pass ${pass.name}`);
      this.pendingPasses.push({ pass, at });
    }
    return () => {
      const i = this.pendingPasses.findIndex((p) => p.pass === pass);
      if (i >= 0) this.pendingPasses.splice(i, 1)[0]!.pass.destroy?.();
      else if (this.graph_ && getGraphPass(this.graph_, pass.name) === pass)
        removeGraphPass(this.graph_, pass.name);
    };
  }

  /** Render `v` every frame from now on. Returns a remover (which frees the view's targets). */
  addView(v: HostView): () => void {
    if (this.views.some((x) => x.name === v.name)) throw new Error(`duplicate view ${v.name}`);
    this.views.push(v);
    this.viewRates.set(v, { skipper: createTimeSkipper({ divisor: v.divisor ?? 1 }), frames: 0 });
    return () => {
      const i = this.views.indexOf(v);
      if (i < 0) return;
      this.views.splice(i, 1);
      this.viewRates.delete(v);
      if (this.graph_) releaseGraphView(this.graph_, v.name);
      this.lastViews = this.lastViews.filter((x) => x.name !== v.name);
    };
  }

  /** A graph pass failed (once per distinct pass / phase / message). Returns unsubscribe. */
  onPassError(cb: (e: GraphPassError) => void): () => void {
    this.passErrorListeners.add(cb);
    return () => void this.passErrorListeners.delete(cb);
  }

  get renderResolution(): RenderResolutionPreset {
    return this.preset;
  }

  /**
   * The explicit resolution change (#13): the next frame renders at the new size, so each
   * view's targets are reallocated once. Window resizes never reallocate a fixed preset.
   */
  setRenderResolution(p: RenderResolutionPreset): void {
    if (!isRenderResolutionPreset(p)) throw new Error(`unknown render resolution ${String(p)}`);
    this.preset = p;
  }

  /** Render size of a view with this canvas pixel size and scale (preset x scale). */
  viewRenderSize(canvas: Size, scale = 1): Size {
    return renderSize({ resolution: presetSize(this.preset, canvas), scale });
  }

  /** Graph JSON for the views of the last frame (stage 5 E3, test hooks). */
  graphJSON(): GraphJSON | null {
    return this.graph_ ? graphToJSON(this.graph_, this.lastViews) : null;
  }

  private renderGraph(f: HostFrame): void {
    const g = this.graph_;
    const device = this.device;
    if (!g || !device || this.views.length === 0) return;
    const ran: HostView[] = [];
    const views: View[] = [];
    for (const v of [...this.views]) {
      try {
        if (!this.viewDue(v, f.timestamp)) continue;
        const output = v.output();
        if (!output) continue;
        const monitor = v.monitor?.() ?? null;
        // one encode per view: from `graded` (post on) or from `scene` (the view skips `post`)
        const postOn = !v.queues || v.queues.includes('post');
        const exclude = [
          ...(v.exclude ?? []),
          postOn ? ENCODE_RAW : 'encode',
          ...(monitor ? [] : [PRESENT_MONITOR]),
        ];
        views.push({
          name: v.name,
          camera: v.camera(),
          resolution: presetSize(this.preset, v.canvasSize()),
          scale: v.scale ?? 1,
          exclude,
          queues: v.queues,
          external: monitor
            ? { [GRAPH_OUTPUT]: output, [GRAPH_MONITOR]: monitor }
            : { [GRAPH_OUTPUT]: output },
        });
        ran.push(v);
        this.viewRates.get(v)!.frames++;
      } catch (e) {
        this.log.error(`[host] view ${v.name} failed`, e);
      }
    }
    if (views.length === 0) return;
    this.lastViews = views;
    const mode = this.panic.mode();
    // The post chain failed (a pass disabled by a throw): the fallback blit stands in for it.
    this.postFailed = graphErrors(g)
      .filter(
        (e) =>
          e.disabled && getGraphPass(g, e.pass)?.queue === 'post' && e.pass !== POST_FALLBACK_PASS,
      )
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
      });
      if (mode === 'blackout') blackoutOutputs(encoder, views);
      device.queue.submit([encoder.finish()]);
      afterSubmitGraph(g, device.queue);
      if (this.awaitingFirstFrame) {
        this.awaitingFirstFrame = false;
        const ms = this.now() - this.lostAt;
        this.recoveryStats = {
          ...this.recoveryStats,
          count: this.recoveryStats.count + 1,
          lastMs: ms,
        };
        this.log.log(`[host] first frame after device loss: ${ms.toFixed(0)} ms`);
      }
    } catch (e) {
      // e.g. finish() on an encoder a failed pass left half-recorded: skip the frame, keep looping
      this.log.error('[host] graph frame failed', e);
    }
    for (const v of ran) {
      try {
        v.afterSubmit?.();
      } catch (e) {
        this.log.error(`[host] view ${v.name} afterSubmit failed`, e);
      }
    }
    for (const cb of this.afterGraph.splice(0)) {
      try {
        cb();
      } catch (e) {
        this.log.error('[host] after-graph callback failed', e);
      }
    }
  }

  /** Rate divisor of a view: is it due on this rendered frame? (divisor 1: always) */
  private viewDue(v: HostView, timestamp: number): boolean {
    const r = this.viewRates.get(v);
    if (!r) return false;
    const n = v.divisor ?? 1;
    if (r.skipper.divisor !== n) setTimeSkipperDivisor(r.skipper, n);
    return execTimeSkipper(r.skipper, timestamp) !== null;
  }

  /**
   * One-shot: runs right after the next graph frame's submit, in the same task (the canvases hold
   * that frame; a debug-tap readback started here reads that frame). Test hooks / probes.
   */
  afterNextGraphFrame(cb: () => void): void {
    this.afterGraph.push(cb);
  }

  // --- loop ------------------------------------------------------------------

  /** Register a client; returns its removal function. The loop runs while a client is present. */
  addClient(c: HostClient): () => void {
    if (!this.clients.includes(c)) {
      this.clients.push(c);
      // stable: equal orders keep registration order
      this.clients.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    }
    this.ensureLoop();
    return () => this.removeClient(c);
  }

  removeClient(c: HostClient): void {
    const i = this.clients.indexOf(c);
    if (i >= 0) this.clients.splice(i, 1);
    if (!this.wantsLoop()) this.stopLoop();
  }

  hasClient(c: HostClient): boolean {
    return this.clients.includes(c);
  }

  /** Is a frame scheduled (the loop is live)? */
  get running(): boolean {
    return this.handle !== null;
  }

  /**
   * One-shot callback at the start of the next host tick (before the clients), rAF-shaped so it
   * drops into schedulers that take a `requestFrame`. Keeps the loop alive until it ran.
   */
  readonly requestFrame = (cb: (t: number) => void): number => {
    const h = this.nextOneShot++;
    this.oneShots.set(h, cb);
    this.ensureLoop();
    return h;
  };

  readonly cancelFrame = (h: number): void => {
    this.oneShots.delete(h);
    if (!this.wantsLoop()) this.stopLoop();
  };

  setDivisor(n: number): void {
    setTimeSkipperDivisor(this.skipper, n);
  }

  stats(): HostStats {
    return {
      ticks: this.skipper.ticks,
      rendered: this.skipper.rendered,
      skipped: this.skipper.skipped,
      steps: this.accumulator.totalSteps,
      droppedSteps: this.accumulator.droppedSteps,
      divisor: this.skipper.divisor,
      fixedDt: this.accumulator.fixedDt,
      render: {
        preset: this.preset,
        views: this.lastViews.map((v) => ({ name: v.name, ...renderSize(v) })),
      },
      recovery: { ...this.recoveryStats },
      panic: this.panic.mode(),
      postFallback: this.fallbackActive(),
      failedPasses: this.failedPasses(),
      viewFrames: Object.fromEntries(
        this.views.map((v) => [v.name, this.viewRates.get(v)!.frames]),
      ),
    };
  }

  private wantsLoop(): boolean {
    if (this.disposed || this.lostInfo || this.recovering) return false;
    return this.oneShots.size > 0 || (this.clients.length > 0 && this.dev !== null);
  }

  private ensureLoop(): void {
    if (this.handle !== null || !this.wantsLoop()) return;
    this.handle = this.raf(this.tick);
  }

  private stopLoop(): void {
    if (this.handle !== null) this.caf(this.handle);
    this.handle = null;
  }

  private readonly tick = (timestamp?: number): void => {
    this.handle = null;
    if (!this.wantsLoop()) return;
    this.handle = this.raf(this.tick);
    const t = typeof timestamp === 'number' ? timestamp : this.now();

    if (this.oneShots.size > 0) {
      const due = [...this.oneShots.values()];
      this.oneShots.clear();
      for (const cb of due) {
        try {
          cb(t);
        } catch (e) {
          this.log.error('[host] frame callback failed', e);
        }
      }
    }
    if (this.clients.length === 0 || !this.device) {
      if (!this.wantsLoop()) this.stopLoop(); // only one-shots kept it alive
      return;
    }

    const d = execTimeSkipper(this.skipper, t);
    if (!d) return;
    const fixedDt = this.accumulator.fixedDt;
    // First rendered frame: one nominal step, so simulation starts moving at once.
    const dt = d.first ? fixedDt : Math.min(d.dt, MAX_FRAME_DT);
    const { steps } = execTimeAccumulator(this.accumulator, dt);
    const frame: HostFrame = {
      timestamp: t,
      time: d.time,
      dt,
      steps,
      fixedDt,
      simDt: steps * fixedDt,
      index: this.index++,
    };
    for (const c of [...this.clients]) {
      if (!this.clients.includes(c)) continue; // removed by an earlier client this frame
      try {
        c.frame(frame);
      } catch (e) {
        this.log.error('[host] client frame failed', e);
      }
    }
    this.renderGraph(frame);
  };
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
