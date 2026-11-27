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
  createResourcePool,
  poolBuffer,
  releasePoolResource,
  releasePoolView,
  destroyResourcePool,
  poolExternalTexture,
  poolTexture,
} from './resources';
import {
  FrameSpan,
  PassTimers,
  type PassTiming,
  type TimingSource,
  createPassTimers,
  disposePassTimers,
  afterSubmitTimers,
  passTimerStats,
  beginTimersFrame,
  markTimer,
  recordTimerCpu,
  endTimersFrame,
  createFrameSpan,
  trackFrameSpan,
} from './timers';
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
export type RenderGraph<V = unknown> = {
  readonly queues: readonly string[];
  readonly list: GraphPass<V>[];
  readonly decls: Map<string, ResourceDecl>;
  readonly disabledByUser: Set<string>;
  readonly errors_: Map<string, GraphPassError>;
  readonly reported: Set<string>;
  device: GPUDevice | undefined;
  pool_: ResourcePool | null;
  timers_: PassTimers | null;
  readonly frameSpan: FrameSpan;
  /** Handles allocated in the last execute, by view. */
  readonly lastHandles: Map<string, Map<string, TextureHandle | BufferHandle>>;
  readonly opts: RenderGraphOptions;
};

export function createRenderGraph<V = unknown>(opts: RenderGraphOptions = {}): RenderGraph<V> {
  const g: RenderGraph<V> = {
    queues: opts.queues ?? DEFAULT_QUEUES,
    list: [],
    decls: new Map<string, ResourceDecl>(),
    disabledByUser: new Set<string>(),
    errors_: new Map<string, GraphPassError>(),
    reported: new Set<string>(),
    device: opts.device,
    pool_: null,
    timers_: null,
    frameSpan: createFrameSpan(opts.timerWindow ?? 16),
    lastHandles: new Map<string, Map<string, TextureHandle | BufferHandle>>(),
    opts,
  };
  if (new Set(g.queues).size !== g.queues.length) throw new Error('duplicate queue name');
  return g;
}

// ---- resources ----

export function declareResource<V>(g: RenderGraph<V>, d: ResourceDecl): void {
  validateDecl(d);
  if (g.decls.has(d.name)) throw new Error(`duplicate resource ${d.name}`);
  g.decls.set(d.name, { ...d });
}

/** Remove a declaration and its GPU objects. */
export function undeclareResource<V>(g: RenderGraph<V>, name: string): void {
  g.decls.delete(name);
  if (g.pool_) releasePoolResource(g.pool_, name);
}

export function graphResource<V = unknown>(
  g: RenderGraph<V>,
  name: string,
): ResourceDecl | undefined {
  return g.decls.get(name);
}

export function graphResources<V>(g: RenderGraph<V>): ResourceDecl[] {
  return [...g.decls.values()];
}

// ---- passes ----

function queueRank<V>(g: RenderGraph<V>, queue: string): number {
  const r = g.queues.indexOf(queue);
  if (r < 0) throw new Error(`unknown queue ${queue} (queues: ${g.queues.join(', ')})`);
  return r;
}

function passIndex<V>(g: RenderGraph<V>, name: string): number {
  const i = g.list.findIndex((p) => p.name === name);
  if (i < 0) throw new Error(`no pass ${name}`);
  return i;
}

/**
 * Insert a pass. Without a position it goes to the end of its queue group; with `before` /
 * `after` the queue rank must still not decrease along the list. Returns a remover.
 */
export function addGraphPass<V = unknown>(
  g: RenderGraph<V>,
  pass: GraphPass<V>,
  at: InsertAt = {},
): () => void {
  if (g.list.some((p) => p.name === pass.name)) throw new Error(`duplicate pass ${pass.name}`);
  const r = queueRank(g, pass.queue);
  let i: number;
  if (at.before !== undefined) i = passIndex(g, at.before);
  else if (at.after !== undefined) i = passIndex(g, at.after) + 1;
  else {
    i = 0;
    for (let k = 0; k < g.list.length; k++) if (queueRank(g, g.list[k]!.queue) <= r) i = k + 1;
  }
  const prev = g.list[i - 1];
  const next = g.list[i];
  if (prev && queueRank(g, prev.queue) > r)
    throw new Error(
      `pass ${pass.name} (queue ${pass.queue}) cannot go after ${prev.name} (queue ${prev.queue}): queue order is ${g.queues.join(' < ')}`,
    );
  if (next && queueRank(g, next.queue) < r)
    throw new Error(
      `pass ${pass.name} (queue ${pass.queue}) cannot go before ${next.name} (queue ${next.queue}): queue order is ${g.queues.join(' < ')}`,
    );
  g.list.splice(i, 0, pass);
  return () => removeGraphPass(g, pass.name);
}

export function removeGraphPass<V>(g: RenderGraph<V>, name: string): void {
  const i = g.list.findIndex((p) => p.name === name);
  if (i >= 0) g.list.splice(i, 1)[0]!.destroy?.();
  g.disabledByUser.delete(name);
  resetGraphPass(g, name);
}

export function getGraphPass<V = unknown>(
  g: RenderGraph<V>,
  name: string,
): GraphPass<V> | undefined {
  return g.list.find((p) => p.name === name);
}

/** Declaration order. */
export function graphPasses<V>(g: RenderGraph<V>): readonly GraphPass<V>[] {
  return [...g.list];
}

/** Disabling keeps the pass's place (re-enabling puts it back where it was). */
export function setGraphPassEnabled<V = unknown>(
  g: RenderGraph<V>,
  name: string,
  on: boolean,
): void {
  passIndex(g, name);
  if (on) g.disabledByUser.delete(name);
  else g.disabledByUser.add(name);
}

export function isGraphPassEnabled<V>(g: RenderGraph<V>, name: string): boolean {
  return !g.disabledByUser.has(name);
}

/** Passes view `v` runs this frame, in order (enabled, not failed, selected by the view). */
export function planGraphView<V = unknown>(
  g: RenderGraph<V>,
  v: Pick<View, 'name' | 'queues' | 'exclude'>,
): GraphPass<V>[] {
  return g.list.filter(
    (p) => isGraphPassEnabled(g, p.name) && !g.errors_.get(p.name)?.disabled && viewRuns(v, p),
  );
}

// ---- validation ----

export function validateGraph<V = unknown>(
  g: RenderGraph<V>,
  views: readonly Pick<View, 'name' | 'queues' | 'exclude'>[] = [],
): GraphIssues {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const p of g.list) {
    for (const n of [...(p.reads ?? []), ...(p.writes ?? [])])
      if (!g.decls.has(n)) errors.push(`pass ${p.name} uses undeclared resource ${n}`);
  }
  for (const v of views) {
    const written = new Set<string>();
    for (const p of planGraphView(g, v)) {
      for (const n of p.reads ?? []) {
        const d = g.decls.get(n);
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

export function graphErrors<V>(g: RenderGraph<V>): readonly GraphPassError[] {
  return [...g.errors_.values()];
}

export function resetGraphPass<V>(g: RenderGraph<V>, name: string): void {
  g.errors_.delete(name);
  for (const k of [...g.reported]) if (k.startsWith(`${name}\0`)) g.reported.delete(k);
}

function failGraphPass<V = unknown>(
  g: RenderGraph<V>,
  p: GraphPass<V>,
  phase: PassPhase,
  err: unknown,
): void {
  const message = err instanceof Error ? err.message : String(err);
  const prev = g.errors_.get(p.name);
  const count = (prev?.count ?? 0) + 1;
  const e: GraphPassError = {
    pass: p.name,
    phase,
    message,
    count,
    disabled: phase === 'encode' || phase === 'compute',
  };
  if (!prev?.disabled || e.disabled) g.errors_.set(p.name, e);
  else prev.count = count;
  const key = `${p.name}\0${phase}\0${message}`;
  const first = !g.reported.has(key);
  g.reported.add(key);
  if (first || count % 1000 === 0)
    (g.opts.log ?? console).warn(
      `[graph pass ${p.name}] ${phase} failed${e.disabled ? ' (disabled)' : ''}: ${message}` +
        (count > 1 ? ` (x${count})` : ''),
    );
  if (first) g.opts.onError?.(e);
}

// ---- execution ----

function requireGraphDevice<V>(g: RenderGraph<V>): GPUDevice {
  if (!g.device) throw new Error('RenderGraph: no device (pass one in the options)');
  return g.device;
}

function graphPool<V>(g: RenderGraph<V>): ResourcePool {
  return (g.pool_ ??= createResourcePool(requireGraphDevice(g)));
}

function graphTimers<V>(g: RenderGraph<V>): PassTimers {
  return (g.timers_ ??= createPassTimers(requireGraphDevice(g), g.opts.timerWindow ?? 16));
}

function allocateHandles<V = unknown>(
  g: RenderGraph<V>,
  v: View<V>,
  size: { width: number; height: number },
  names: Iterable<string>,
): Map<string, TextureHandle | BufferHandle> {
  const out = g.lastHandles.get(v.name) ?? new Map<string, TextureHandle | BufferHandle>();
  for (const n of names) {
    const d = g.decls.get(n);
    if (!d) throw new Error(`undeclared resource ${n}`);
    if (d.kind === 'buffer') out.set(n, poolBuffer(graphPool(g), d, v.name));
    else if (d.external) {
      const t = v.external?.[n];
      if (!t) throw new Error(`view ${v.name}: external texture ${n} not provided`);
      out.set(n, poolExternalTexture(graphPool(g), d, v.name, t));
    } else out.set(n, poolTexture(graphPool(g), d, v.name, size));
  }
  g.lastHandles.set(v.name, out);
  return out;
}

/**
 * Record one frame for `views` (in the given order) into `encoder`. The caller submits, then
 * calls `afterSubmit(queue)`. Views left out this frame keep their resources (half-rate views);
 * `releaseView` frees them.
 */
export function executeGraph<V = unknown>(
  g: RenderGraph<V>,
  encoder: GPUCommandEncoder,
  views: readonly View<V>[],
  frame: FrameInfo,
): void {
  const device = requireGraphDevice(g);
  const { errors } = validateGraph(g);
  if (errors.length) throw new Error(`render graph invalid: ${errors.join('; ')}`);
  const names = new Set<string>();
  for (const v of views) {
    if (names.has(v.name)) throw new Error(`duplicate view ${v.name}`);
    names.add(v.name);
  }
  const plans = views.map((v) => planGraphView(g, v));
  const timers = graphTimers(g);
  beginTimersFrame(
    timers,
    plans.reduce((n, p) => n + p.length + 1, 0),
  );

  // once per frame, for every pass any view runs
  const ran = new Set<GraphPass<V>>();
  for (const plan of plans) for (const p of plan) ran.add(p);
  const skipped = new Set<GraphPass<V>>();
  for (const p of g.list) {
    if (!ran.has(p) || !p.prepareFrame) continue;
    try {
      p.prepareFrame(frame, device);
    } catch (err) {
      failGraphPass(g, p, 'prepareFrame', err);
      skipped.add(p);
    }
  }

  // compute nodes: once per frame, before any view draws (same encoder, one submit)
  for (const p of g.list) {
    if (!ran.has(p) || skipped.has(p) || !p.compute) continue;
    if (g.errors_.get(p.name)?.disabled) continue;
    try {
      p.compute(encoder, frame, device);
    } catch (err) {
      failGraphPass(g, p, 'compute', err);
      skipped.add(p);
    }
  }

  views.forEach((v, vi) => {
    const plan = plans[vi]!.filter((p) => !skipped.has(p));
    const size = renderSize(v);
    const used = new Set<string>();
    for (const p of plan) for (const n of [...(p.reads ?? []), ...(p.writes ?? [])]) used.add(n);
    const handles = allocateHandles(g, v, size, used);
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
        const prev = g.errors_.get(p.name);
        if (prev && !prev.disabled) g.errors_.delete(p.name);
        ctxs.set(p, ctx);
        ok.push(p);
      } catch (err) {
        failGraphPass(g, p, 'prepare', err);
      }
    }
    markTimer(timers, encoder, null);
    for (const p of ok) {
      if (g.errors_.get(p.name)?.disabled) continue; // failed in an earlier view this frame
      const t0 = nowMs();
      try {
        p.encode?.(encoder, ctxs.get(p)!);
      } catch (err) {
        failGraphPass(g, p, 'encode', err);
      }
      const label = `${v.name}/${p.name}`;
      recordTimerCpu(timers, label, nowMs() - t0);
      markTimer(timers, encoder, label);
    }
  });
  endTimersFrame(timers, encoder);
}

/**
 * Device recovery (decision 0011 #15): the GPU device was lost and a new one is in use. Keeps the
 * declarations and the passes in their places (the standard passes re-create their pipelines
 * when `ctx.device` changes); drops everything bound to the old device: resource pool, timers,
 * handles, and the failure state (a pass disabled by an encode throw gets another try).
 */
export function rebindGraph<V>(g: RenderGraph<V>, device: GPUDevice): void {
  try {
    if (g.pool_) destroyResourcePool(g.pool_);
  } catch {
    // objects of a destroyed device: nothing left to free
  }
  g.pool_ = null;
  try {
    if (g.timers_) disposePassTimers(g.timers_);
  } catch {
    // same
  }
  g.timers_ = null;
  g.lastHandles.clear();
  g.errors_.clear();
  g.reported.clear();
  g.device = device;
}

/** After the host's `queue.submit`: pass readbacks, timer maps, frame span. */
export function afterSubmitGraph<V = unknown>(
  g: RenderGraph<V>,
  queue?: Pick<GPUQueue, 'onSubmittedWorkDone'>,
): void {
  if (queue) trackFrameSpan(g.frameSpan, queue);
  for (const p of g.list) {
    if (!p.afterSubmit) continue;
    try {
      p.afterSubmit();
    } catch (err) {
      failGraphPass(g, p, 'afterSubmit', err);
    }
  }
  if (g.timers_) afterSubmitTimers(g.timers_);
}

/** Convenience frame: encoder -> execute -> submit -> afterSubmit. */
export function runGraphFrame<V = unknown>(
  g: RenderGraph<V>,
  views: readonly View<V>[],
  frame: FrameInfo,
): void {
  const device = requireGraphDevice(g);
  const encoder = device.createCommandEncoder({ label: 'render-graph frame' });
  executeGraph(g, encoder, views, frame);
  device.queue.submit([encoder.finish()]);
  afterSubmitGraph(g, device.queue);
}

/** A resource of a view as allocated by the last execute (e.g. to blit the output). */
export function graphHandle<V = unknown>(
  g: RenderGraph<V>,
  view: string,
  name: string,
): TextureHandle | BufferHandle | undefined {
  return g.lastHandles.get(view)?.get(name);
}

/** Debug tap: read back a texture of a view (contents as of the last submitted frame). */
export async function readbackGraphTexture<V = unknown>(
  g: RenderGraph<V>,
  view: string,
  name: string,
  region?: Partial<Region>,
): Promise<Readback> {
  const h = graphHandle(g, view, name);
  if (!h)
    throw new Error(`debug tap: ${view}/${name} was not allocated (no pass of the view uses it)`);
  if (h.kind !== 'texture') throw new Error(`debug tap: ${name} is a buffer`);
  return readTexture(requireGraphDevice(g), h.texture, region);
}

export function graphTimings<V>(g: RenderGraph<V>): GraphTimings {
  return {
    source: g.timers_?.source ?? (g.device?.features.has('timestamp-query') ? 'gpu' : 'none'),
    frameSpanMs: g.frameSpan.ms,
    frameSpanMsRaw: g.frameSpan.msRaw,
    passes: g.timers_ ? passTimerStats(g.timers_) : {},
  };
}

export function releaseGraphView<V>(g: RenderGraph<V>, name: string): void {
  if (g.pool_) releasePoolView(g.pool_, name);
  g.lastHandles.delete(name);
}

export function destroyGraph<V>(g: RenderGraph<V>): void {
  for (const p of g.list) p.destroy?.();
  if (g.pool_) destroyResourcePool(g.pool_);
  if (g.timers_) disposePassTimers(g.timers_);
  g.lastHandles.clear();
}

// ---- JSON ----

/** Plain-data snapshot (stage 5 E3 graph view). */
export function graphToJSON<V = unknown>(
  g: RenderGraph<V>,
  views: readonly View<unknown>[] = [],
): GraphJSON {
  return {
    version: 1,
    queues: [...g.queues],
    resources: [...g.decls.values()].map((d) =>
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
    passes: g.list.map((p) => ({
      name: p.name,
      queue: p.queue,
      reads: [...(p.reads ?? [])],
      writes: [...(p.writes ?? [])],
      views: p.views ? [...p.views] : null,
      enabled: isGraphPassEnabled(g, p.name),
      failed: !!g.errors_.get(p.name)?.disabled,
    })),
    views: views.map((v) => ({
      name: v.name,
      resolution: { ...v.resolution },
      scale: v.scale ?? 1,
      renderSize: renderSize(v),
      queues: v.queues ? [...v.queues] : null,
      exclude: [...(v.exclude ?? [])],
      passes: planGraphView(g, v).map((p) => p.name),
    })),
  };
}
