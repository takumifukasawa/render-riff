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
 * Also: canvas configuration on the device (`configureCanvas`), one-shot frame callbacks in the
 * same loop (`requestFrame`, used by the capture schedulers instead of their own rAF), device-loss
 * notification. Device ownership is here only, so T411 can move the host to the output page.
 */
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

export interface HostStats {
  ticks: number;
  rendered: number;
  skipped: number;
  steps: number;
  droppedSteps: number;
  divisor: number;
  fixedDt: number;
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
}

export class RenderHost {
  private readonly gpuApi: GPU | undefined;
  private readonly raf: (cb: FrameRequestCallback) => number;
  private readonly caf: (handle: number) => void;
  private readonly now: () => number;
  private readonly log: Pick<Console, 'log' | 'warn' | 'error'>;
  private readonly storageBytes: number;
  readonly skipper: TimeSkipper;
  readonly accumulator: TimeAccumulator;

  private devicePromise: Promise<GPUDevice> | null = null;
  private dev: GPUDevice | null = null;
  private fmt: GPUTextureFormat | null = null;
  private lostInfo: DeviceLost | null = null;
  private disposed = false;
  private readonly lostListeners = new Set<(l: DeviceLost) => void>();

  private readonly clients: HostClient[] = [];
  private readonly oneShots = new Map<number, (t: number) => void>();
  private nextOneShot = 1;
  private handle: number | null = null;
  private index = 0;

  constructor(o: RenderHostOptions = {}) {
    this.gpuApi = 'gpu' in o ? o.gpu : globalThis.navigator?.gpu;
    this.raf = o.requestFrame ?? ((cb) => requestAnimationFrame(cb));
    this.caf = o.cancelFrame ?? ((h) => cancelAnimationFrame(h));
    this.now = o.now ?? (() => performance.now());
    this.log = o.log ?? console;
    this.storageBytes = o.storageBytes ?? 0;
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
    const device = await adapter.requestDevice({ requiredLimits, requiredFeatures });
    if (this.disposed) {
      device.destroy();
      throw new Error('render host disposed');
    }
    void device.lost.then((info) => this.onLost(info));
    device.addEventListener('uncapturederror', (e) => {
      this.log.error(
        `[host] uncaptured WebGPU error: ${(e as GPUUncapturedErrorEvent).error.message}`,
      );
    });
    this.fmt = api.getPreferredCanvasFormat();
    this.dev = device;
    this.ensureLoop();
    return device;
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

  // No recovery yet (decision 0011 #15 lands in T410): the host stays dead.
  private onLost(info: GPUDeviceLostInfo): void {
    if (this.disposed) return; // device.destroy() from dispose()
    this.log.error(`[host] device lost (${info.reason}): ${info.message}`);
    this.lostInfo = { reason: info.reason, message: info.message };
    this.stopLoop();
    for (const l of [...this.lostListeners]) l(this.lostInfo);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopLoop();
    this.clients.length = 0;
    this.oneShots.clear();
    this.dev?.destroy();
    this.dev = null;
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
    };
  }

  private wantsLoop(): boolean {
    if (this.disposed || this.lostInfo) return false;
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
  };
}
