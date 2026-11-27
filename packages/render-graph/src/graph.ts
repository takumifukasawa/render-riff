/**
 * The render graph (decision 0011 #10, #22): declared resources + a linear, declarative pass
 * list, executed for the views the caller hands in.
 *
 * - Order = declaration order, always. Queues only constrain it (rank never decreases); removing
 *   or disabling a pass never moves another. No reordering by dependencies, no pooling / aliasing.
 * - Passes are isolated like gpu-pass `PassRegistry`: a pass that throws in prepare is skipped
 *   for that frame (retried next frame); one that throws in encode is disabled until `reset`.
 * - The pure parts (insert / plan / validate / JSON) need no device; `execute` / `readback` do.
 */
import type {
  FrameInfo,
  GraphPass,
  GraphPassError,
  PassContext,
  PassPhase,
  PassResources,
} from './pass';
import { DEFAULT_QUEUES } from './queues';
import { readTexture, type Readback, type Region } from './readback';
import {
  DEFAULT_COLOR_FORMAT,
  ResourcePool,
  validateDecl,
  type BufferHandle,
  type ResourceDecl,
  type TextureHandle,
  type TextureSize,
} from './resources';
import { FrameSpan, PassTimers, type PassTiming, type TimingSource } from './timers';
import { renderSize, viewRuns, type View } from './view';

export interface RenderGraphOptions {
  /** Needed for execute / readback / timers. Planning and JSON work without one. */
  device?: GPUDevice;
  /** Ranked queue names (default DEFAULT_QUEUES). */
  queues?: readonly string[];
  /** Readings averaged by the timers (default 16; 1 = raw). */
  timerWindow?: number;
  /** Called once per distinct (pass, phase, message). */
  onError?: (e: GraphPassError) => void;
  log?: Pick<Console, 'warn'>;
}

export interface InsertAt {
  before?: string;
  after?: string;
}

export interface GraphIssues {
  /** Must be fixed (execute throws on these). */
  errors: string[];
  /**
   * Probably wrong: a texture read with no earlier writer in the view (a pass toggled off in that
   * view, or intended previous-frame feedback). Buffers and external textures are not checked.
   */
  warnings: string[];
}

export interface GraphTimings {
  source: TimingSource;
  /** Budget number: submit -> GPU done, averaged (ms). */
  frameSpanMs: number | null;
  frameSpanMsRaw: number | null;
  /** By `<view>/<pass>`. Display only: the sum over-counts on TBDR GPUs (S402). */
  passes: Record<string, PassTiming>;
}

export interface GraphJSON {
  version: 1;
  queues: string[];
  resources: Array<
    | {
        kind: 'texture';
        name: string;
        format: string;
        size: TextureSize;
        mips: number | 'full';
        usage: string[];
        scope: 'view' | 'global';
        external: boolean;
      }
    | { kind: 'buffer'; name: string; size: number; usage: string[]; scope: 'view' | 'global' }
  >;
  passes: Array<{
    name: string;
    queue: string;
    reads: string[];
    writes: string[];
    views: string[] | null;
    enabled: boolean;
    /** Disabled after an encode failure. */
    failed: boolean;
  }>;
  views: Array<{
    name: string;
    resolution: { width: number; height: number };
    scale: number;
    renderSize: { width: number; height: number };
    queues: string[] | null;
    exclude: string[];
    /** Passes this view runs, in order. */
    passes: string[];
  }>;
}

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class RenderGraph<V = unknown> {
  readonly queues: readonly string[];
  private readonly list: GraphPass<V>[] = [];
  private readonly decls = new Map<string, ResourceDecl>();
  private readonly disabledByUser = new Set<string>();
  private readonly errors_ = new Map<string, GraphPassError>();
  private readonly reported = new Set<string>();
  private device: GPUDevice | undefined;
  private pool_: ResourcePool | null = null;
  private timers_: PassTimers | null = null;
  readonly frameSpan: FrameSpan;
  /** Handles allocated in the last execute, by view. */
  private readonly lastHandles = new Map<string, Map<string, TextureHandle | BufferHandle>>();

  constructor(private readonly opts: RenderGraphOptions = {}) {
    this.queues = opts.queues ?? DEFAULT_QUEUES;
    if (new Set(this.queues).size !== this.queues.length) throw new Error('duplicate queue name');
    this.device = opts.device;
    this.frameSpan = new FrameSpan(opts.timerWindow ?? 16);
  }

  // ---- resources ----

  declare(d: ResourceDecl): this {
    validateDecl(d);
    if (this.decls.has(d.name)) throw new Error(`duplicate resource ${d.name}`);
    this.decls.set(d.name, { ...d });
    return this;
  }

  /** Remove a declaration and its GPU objects. */
  undeclare(name: string): void {
    this.decls.delete(name);
    this.pool_?.releaseResource(name);
  }

  resource(name: string): ResourceDecl | undefined {
    return this.decls.get(name);
  }

  resources(): ResourceDecl[] {
    return [...this.decls.values()];
  }

  // ---- passes ----

  private rank(queue: string): number {
    const r = this.queues.indexOf(queue);
    if (r < 0) throw new Error(`unknown queue ${queue} (queues: ${this.queues.join(', ')})`);
    return r;
  }

  private indexOf(name: string): number {
    const i = this.list.findIndex((p) => p.name === name);
    if (i < 0) throw new Error(`no pass ${name}`);
    return i;
  }

  /**
   * Insert a pass. Without a position it goes to the end of its queue group; with `before` /
   * `after` the queue rank must still not decrease along the list. Returns a remover.
   */
  add(pass: GraphPass<V>, at: InsertAt = {}): () => void {
    if (this.list.some((p) => p.name === pass.name)) throw new Error(`duplicate pass ${pass.name}`);
    const r = this.rank(pass.queue);
    let i: number;
    if (at.before !== undefined) i = this.indexOf(at.before);
    else if (at.after !== undefined) i = this.indexOf(at.after) + 1;
    else {
      i = 0;
      for (let k = 0; k < this.list.length; k++) if (this.rank(this.list[k]!.queue) <= r) i = k + 1;
    }
    const prev = this.list[i - 1];
    const next = this.list[i];
    if (prev && this.rank(prev.queue) > r)
      throw new Error(
        `pass ${pass.name} (queue ${pass.queue}) cannot go after ${prev.name} (queue ${prev.queue}): queue order is ${this.queues.join(' < ')}`,
      );
    if (next && this.rank(next.queue) < r)
      throw new Error(
        `pass ${pass.name} (queue ${pass.queue}) cannot go before ${next.name} (queue ${next.queue}): queue order is ${this.queues.join(' < ')}`,
      );
    this.list.splice(i, 0, pass);
    return () => this.remove(pass.name);
  }

  remove(name: string): void {
    const i = this.list.findIndex((p) => p.name === name);
    if (i >= 0) this.list.splice(i, 1)[0]!.destroy?.();
    this.disabledByUser.delete(name);
    this.reset(name);
  }

  get(name: string): GraphPass<V> | undefined {
    return this.list.find((p) => p.name === name);
  }

  /** Declaration order. */
  passes(): readonly GraphPass<V>[] {
    return [...this.list];
  }

  /** Disabling keeps the pass's place (re-enabling puts it back where it was). */
  setEnabled(name: string, on: boolean): void {
    this.indexOf(name);
    if (on) this.disabledByUser.delete(name);
    else this.disabledByUser.add(name);
  }

  isEnabled(name: string): boolean {
    return !this.disabledByUser.has(name);
  }

  /** Passes view `v` runs this frame, in order (enabled, not failed, selected by the view). */
  plan(v: Pick<View, 'name' | 'queues' | 'exclude'>): GraphPass<V>[] {
    return this.list.filter(
      (p) => this.isEnabled(p.name) && !this.errors_.get(p.name)?.disabled && viewRuns(v, p),
    );
  }

  // ---- validation ----

  validate(views: readonly Pick<View, 'name' | 'queues' | 'exclude'>[] = []): GraphIssues {
    const errors: string[] = [];
    const warnings: string[] = [];
    for (const p of this.list) {
      for (const n of [...(p.reads ?? []), ...(p.writes ?? [])])
        if (!this.decls.has(n)) errors.push(`pass ${p.name} uses undeclared resource ${n}`);
    }
    for (const v of views) {
      const written = new Set<string>();
      for (const p of this.plan(v)) {
        for (const n of p.reads ?? []) {
          const d = this.decls.get(n);
          // buffers are usually uploaded by the host / prepare; external textures come filled
          const gpuWritten = d?.kind === 'texture' && !d.external;
          if (gpuWritten && !written.has(n) && !(p.writes ?? []).includes(n))
            warnings.push(`view ${v.name}: pass ${p.name} reads ${n} before any pass writes it`);
        }
        for (const n of p.writes ?? []) written.add(n);
      }
    }
    return { errors, warnings };
  }

  // ---- errors ----

  errors(): readonly GraphPassError[] {
    return [...this.errors_.values()];
  }

  reset(name: string): void {
    this.errors_.delete(name);
    for (const k of [...this.reported]) if (k.startsWith(`${name}\0`)) this.reported.delete(k);
  }

  private fail(p: GraphPass<V>, phase: PassPhase, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    const prev = this.errors_.get(p.name);
    const count = (prev?.count ?? 0) + 1;
    const e: GraphPassError = {
      pass: p.name,
      phase,
      message,
      count,
      disabled: phase === 'encode' || phase === 'compute',
    };
    if (!prev?.disabled || e.disabled) this.errors_.set(p.name, e);
    else prev.count = count;
    const key = `${p.name}\0${phase}\0${message}`;
    const first = !this.reported.has(key);
    this.reported.add(key);
    if (first || count % 1000 === 0)
      (this.opts.log ?? console).warn(
        `[graph pass ${p.name}] ${phase} failed${e.disabled ? ' (disabled)' : ''}: ${message}` +
          (count > 1 ? ` (x${count})` : ''),
      );
    if (first) this.opts.onError?.(e);
  }

  // ---- execution ----

  private requireDevice(): GPUDevice {
    if (!this.device) throw new Error('RenderGraph: no device (pass one in the options)');
    return this.device;
  }

  private pool(): ResourcePool {
    return (this.pool_ ??= new ResourcePool(this.requireDevice()));
  }

  private timers(): PassTimers {
    return (this.timers_ ??= new PassTimers(this.requireDevice(), this.opts.timerWindow ?? 16));
  }

  private allocate(
    v: View<V>,
    size: { width: number; height: number },
    names: Iterable<string>,
  ): Map<string, TextureHandle | BufferHandle> {
    const out = this.lastHandles.get(v.name) ?? new Map<string, TextureHandle | BufferHandle>();
    for (const n of names) {
      const d = this.decls.get(n);
      if (!d) throw new Error(`undeclared resource ${n}`);
      if (d.kind === 'buffer') out.set(n, this.pool().buffer(d, v.name));
      else if (d.external) {
        const t = v.external?.[n];
        if (!t) throw new Error(`view ${v.name}: external texture ${n} not provided`);
        out.set(n, this.pool().external(d, v.name, t));
      } else out.set(n, this.pool().texture(d, v.name, size));
    }
    this.lastHandles.set(v.name, out);
    return out;
  }

  /**
   * Record one frame for `views` (in the given order) into `encoder`. The caller submits, then
   * calls `afterSubmit(queue)`. Views left out this frame keep their resources (half-rate views);
   * `releaseView` frees them.
   */
  execute(encoder: GPUCommandEncoder, views: readonly View<V>[], frame: FrameInfo): void {
    const device = this.requireDevice();
    const { errors } = this.validate();
    if (errors.length) throw new Error(`render graph invalid: ${errors.join('; ')}`);
    const names = new Set<string>();
    for (const v of views) {
      if (names.has(v.name)) throw new Error(`duplicate view ${v.name}`);
      names.add(v.name);
    }
    const plans = views.map((v) => this.plan(v));
    const timers = this.timers();
    timers.beginFrame(plans.reduce((n, p) => n + p.length + 1, 0));

    // once per frame, for every pass any view runs
    const ran = new Set<GraphPass<V>>();
    for (const plan of plans) for (const p of plan) ran.add(p);
    const skipped = new Set<GraphPass<V>>();
    for (const p of this.list) {
      if (!ran.has(p) || !p.prepareFrame) continue;
      try {
        p.prepareFrame(frame, device);
      } catch (err) {
        this.fail(p, 'prepareFrame', err);
        skipped.add(p);
      }
    }

    // compute nodes: once per frame, before any view draws (same encoder, one submit)
    for (const p of this.list) {
      if (!ran.has(p) || skipped.has(p) || !p.compute) continue;
      if (this.errors_.get(p.name)?.disabled) continue;
      try {
        p.compute(encoder, frame, device);
      } catch (err) {
        this.fail(p, 'compute', err);
        skipped.add(p);
      }
    }

    views.forEach((v, vi) => {
      const plan = plans[vi]!.filter((p) => !skipped.has(p));
      const size = renderSize(v);
      const used = new Set<string>();
      for (const p of plan) for (const n of [...(p.reads ?? []), ...(p.writes ?? [])]) used.add(n);
      const handles = this.allocate(v, size, used);
      const ctxFor = (p: GraphPass<V>): PassContext<V> => {
        const allowed = new Set([...(p.reads ?? []), ...(p.writes ?? [])]);
        const get = (n: string) => {
          if (!allowed.has(n))
            throw new Error(`pass ${p.name} did not declare ${n} in reads / writes`);
          return handles.get(n)!;
        };
        const resources: PassResources = {
          texture: (n) => {
            const h = get(n);
            if (h.kind !== 'texture') throw new Error(`${n} is not a texture`);
            return h;
          },
          buffer: (n) => {
            const h = get(n);
            if (h.kind !== 'buffer') throw new Error(`${n} is not a buffer`);
            return h;
          },
        };
        return { device, view: v, renderSize: size, frame, resources };
      };
      const ctxs = new Map<GraphPass<V>, PassContext<V>>();
      const ok: GraphPass<V>[] = [];
      for (const p of plan) {
        const ctx = ctxFor(p);
        try {
          p.prepare?.(ctx);
          const prev = this.errors_.get(p.name);
          if (prev && !prev.disabled) this.errors_.delete(p.name);
          ctxs.set(p, ctx);
          ok.push(p);
        } catch (err) {
          this.fail(p, 'prepare', err);
        }
      }
      timers.mark(encoder, null);
      for (const p of ok) {
        if (this.errors_.get(p.name)?.disabled) continue; // failed in an earlier view this frame
        const t0 = nowMs();
        try {
          p.encode?.(encoder, ctxs.get(p)!);
        } catch (err) {
          this.fail(p, 'encode', err);
        }
        const label = `${v.name}/${p.name}`;
        timers.recordCpu(label, nowMs() - t0);
        timers.mark(encoder, label);
      }
    });
    timers.endFrame(encoder);
  }

  /**
   * Device recovery (decision 0011 #15): the GPU device was lost and a new one is in use. Keeps the
   * declarations and the passes in their places (the standard passes re-create their pipelines
   * when `ctx.device` changes); drops everything bound to the old device: resource pool, timers,
   * handles, and the failure state (a pass disabled by an encode throw gets another try).
   */
  rebind(device: GPUDevice): void {
    try {
      this.pool_?.destroy();
    } catch {
      // objects of a destroyed device: nothing left to free
    }
    this.pool_ = null;
    try {
      this.timers_?.dispose();
    } catch {
      // same
    }
    this.timers_ = null;
    this.lastHandles.clear();
    this.errors_.clear();
    this.reported.clear();
    this.device = device;
  }

  /** After the host's `queue.submit`: pass readbacks, timer maps, frame span. */
  afterSubmit(queue?: Pick<GPUQueue, 'onSubmittedWorkDone'>): void {
    if (queue) this.frameSpan.track(queue);
    for (const p of this.list) {
      if (!p.afterSubmit) continue;
      try {
        p.afterSubmit();
      } catch (err) {
        this.fail(p, 'afterSubmit', err);
      }
    }
    this.timers_?.afterSubmit();
  }

  /** Convenience frame: encoder -> execute -> submit -> afterSubmit. */
  runFrame(views: readonly View<V>[], frame: FrameInfo): void {
    const device = this.requireDevice();
    const encoder = device.createCommandEncoder({ label: 'render-graph frame' });
    this.execute(encoder, views, frame);
    device.queue.submit([encoder.finish()]);
    this.afterSubmit(device.queue);
  }

  /** A resource of a view as allocated by the last execute (e.g. to blit the output). */
  handle(view: string, name: string): TextureHandle | BufferHandle | undefined {
    return this.lastHandles.get(view)?.get(name);
  }

  /** Debug tap: read back a texture of a view (contents as of the last submitted frame). */
  async readback(view: string, name: string, region?: Partial<Region>): Promise<Readback> {
    const h = this.handle(view, name);
    if (!h)
      throw new Error(`debug tap: ${view}/${name} was not allocated (no pass of the view uses it)`);
    if (h.kind !== 'texture') throw new Error(`debug tap: ${name} is a buffer`);
    return readTexture(this.requireDevice(), h.texture, region);
  }

  timings(): GraphTimings {
    return {
      source:
        this.timers_?.source ?? (this.device?.features.has('timestamp-query') ? 'gpu' : 'none'),
      frameSpanMs: this.frameSpan.ms,
      frameSpanMsRaw: this.frameSpan.msRaw,
      passes: this.timers_?.stats() ?? {},
    };
  }

  releaseView(name: string): void {
    this.pool_?.releaseView(name);
    this.lastHandles.delete(name);
  }

  destroy(): void {
    for (const p of this.list) p.destroy?.();
    this.pool_?.destroy();
    this.timers_?.dispose();
    this.lastHandles.clear();
  }

  // ---- JSON ----

  /** Plain-data snapshot (stage 5 E3 graph view). */
  toJSON(views: readonly View<unknown>[] = []): GraphJSON {
    return {
      version: 1,
      queues: [...this.queues],
      resources: [...this.decls.values()].map((d) =>
        d.kind === 'buffer'
          ? {
              kind: 'buffer' as const,
              name: d.name,
              size: d.size,
              usage: [...d.usage],
              scope: d.scope ?? 'view',
            }
          : {
              kind: 'texture' as const,
              name: d.name,
              format: d.format ?? DEFAULT_COLOR_FORMAT,
              size: d.size ? { ...d.size } : { scale: 1 },
              mips: d.mips ?? 1,
              usage: [...(d.usage ?? ['render', 'sampled']), 'copy-src'],
              scope: d.scope ?? 'view',
              external: d.external ?? false,
            },
      ),
      passes: this.list.map((p) => ({
        name: p.name,
        queue: p.queue,
        reads: [...(p.reads ?? [])],
        writes: [...(p.writes ?? [])],
        views: p.views ? [...p.views] : null,
        enabled: this.isEnabled(p.name),
        failed: !!this.errors_.get(p.name)?.disabled,
      })),
      views: views.map((v) => ({
        name: v.name,
        resolution: { ...v.resolution },
        scale: v.scale ?? 1,
        renderSize: renderSize(v),
        queues: v.queues ? [...v.queues] : null,
        exclude: [...(v.exclude ?? [])],
        passes: this.plan(v).map((p) => p.name),
      })),
    };
  }
}
