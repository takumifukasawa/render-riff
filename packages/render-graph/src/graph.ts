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
import {
  CAPTURE_FULL_MAX_BYTES,
  CAPTURE_MAX_BYTES,
  CAPTURE_SNAPSHOT_HEIGHT,
  attachedTarget,
  captureBlitter,
  createPassRecording,
  createSnapshotBudget,
  prepareCaptureBlitter,
  recordedWork,
  snapshotCandidate,
  takeSnapshotBudget,
  createSnapshotScratch,
  encodeSnapshot,
  mainTarget,
  pipelineInfo,
  readSnapshotBuffer,
  recordingEncoder,
  releaseSnapshotTextures,
  snapshotRefusal,
  type CapturePass,
  type CaptureRequest,
  type CaptureResource,
  type CaptureSkip,
  type CaptureSnapshot,
  type GraphCapture,
  type PassRecording,
  type PassSource,
  type SnapshotBudget,
  type SnapshotCandidate,
  type SnapshotScratch,
} from './capture';
import { activeRectOf, activeSizeOf, isFullRect, type ActiveRect } from './dyn-res';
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
  timedComputeEncoder,
  recordTimerCpu,
  endTimersFrame,
  createFrameSpan,
  trackFrameSpan,
} from './timers';
import { renderSize, viewActiveRect, viewRuns, type View } from './view';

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
    /** F3: the phases the pass has (`compute` runs once per frame, `encode` once per view). */
    phases?: Array<'compute' | 'encode'>;
    /**
     * F3: the pass's last error (prepare / prepareFrame failures too, which skip the pass without
     * disabling it). Omitted when the pass has none.
     */
    error?: { phase: PassPhase; message: string; count: number };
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
    /** F3: dynamic resolution scale of the view (1 = the full render size). */
    activeScale?: number;
    /** F3: the rect of the render targets the passes draw into (`viewActiveRect`). */
    active?: ActiveRect;
  }>;
  /** F3: `validateGraph` for the views given to `graphToJSON`. */
  issues?: GraphIssues;
}

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** A capture asked for and not yet started (waits for a frame that runs its view). */
type PendingCapture = {
  /** The blit pipelines exist (created async before the capture may start). */
  ready: boolean;
  readonly req: CaptureRequest;
  readonly resolve: (c: GraphCapture) => void;
  readonly reject: (e: Error) => void;
};

type CaptureRecord = PassRecording & {
  phases: Set<'compute' | 'encode'>;
  cpuMs: number;
  error?: string;
};

/** The capture being recorded (one frame) or read back. */
type ActiveCapture = PendingCapture & {
  readonly view: string;
  readonly frame: FrameInfo;
  readonly t0: number;
  readonly recs: Map<GraphPass<unknown>, CaptureRecord>;
  readonly candidates: Map<string, SnapshotCandidate[]>;
  budget: SnapshotBudget;
  readonly taken: Array<{ plan: SnapshotCandidate; format: string; buffer: GPUBuffer }>;
  readonly skipped: CaptureSkip[];
  readonly scratch: SnapshotScratch;
  readonly maxBytes: number;
  readonly height: number;
  readonly baselineSpanMs: number | null;
  viewNames: Map<object, string>;
  renderSize: { width: number; height: number };
  executeMs: number;
  /** The frame was recorded (execute returned). */
  executed: boolean;
  /** afterSubmit started the readback. */
  finishing: boolean;
};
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
  /** T419b: the active rect and render size of each view in the last execute (debug tap crop). */
  readonly lastActive?: Map<
    string,
    { active: ActiveRect; size: { width: number; height: number } }
  >;
  /** `PassContext.viewRun` of each view's last frame. Outlives a released view, so it never repeats. */
  readonly viewRuns: Map<string, number>;
  readonly opts: RenderGraphOptions;
  /** D401: a requested frame capture (null = none: the only per-frame cost of capturing). */
  capture_: PendingCapture | null;
  /** D401: the capture recorded in the current frame / being read back. */
  recording_: ActiveCapture | null;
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
    lastActive: new Map(),
    viewRuns: new Map(),
    opts,
    capture_: null,
    recording_: null,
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

function passIndex<V>(list: readonly GraphPass<V>[], name: string): number {
  const i = list.findIndex((p) => p.name === name);
  if (i < 0) throw new Error(`no pass ${name}`);
  return i;
}

/** Where `at` puts `pass` in `list` (which does not hold it); throws when the queue order breaks. */
function insertIndex<V>(
  g: RenderGraph<V>,
  list: readonly GraphPass<V>[],
  pass: GraphPass<V>,
  at: InsertAt,
): number {
  const r = queueRank(g, pass.queue);
  let i: number;
  if (at.before !== undefined) i = passIndex(list, at.before);
  else if (at.after !== undefined) i = passIndex(list, at.after) + 1;
  else {
    i = 0;
    for (let k = 0; k < list.length; k++) if (queueRank(g, list[k]!.queue) <= r) i = k + 1;
  }
  const prev = list[i - 1];
  const next = list[i];
  if (prev && queueRank(g, prev.queue) > r)
    throw new Error(
      `pass ${pass.name} (queue ${pass.queue}) cannot go after ${prev.name} (queue ${prev.queue}): queue order is ${g.queues.join(' < ')}`,
    );
  if (next && queueRank(g, next.queue) < r)
    throw new Error(
      `pass ${pass.name} (queue ${pass.queue}) cannot go before ${next.name} (queue ${next.queue}): queue order is ${g.queues.join(' < ')}`,
    );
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
  g.list.splice(insertIndex(g, g.list, pass, at), 0, pass);
  return () => removeGraphPass(g, pass.name);
}

/**
 * Change only a pass's place in the list: it is not destroyed, and its enabled and failure state
 * stay. A position that breaks the queue order throws and leaves the list as it was.
 */
export function moveGraphPass<V = unknown>(g: RenderGraph<V>, name: string, at: InsertAt): void {
  const from = passIndex(g.list, name);
  const pass = g.list[from]!;
  const to = insertIndex(
    g,
    g.list.filter((p) => p !== pass),
    pass,
    at,
  );
  g.list.splice(from, 1);
  g.list.splice(to, 0, pass);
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
  passIndex(g.list, name);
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
  // a recorded frame that was never submitted (the host dropped it): its capture fails
  if (g.recording_ && !g.recording_.finishing)
    cancelGraphCapture(g, 'the captured frame was not submitted');
  // D401: the captured frame (null on every other frame)
  const cap = g.capture_ ? beginCapture(g, views, frame) : null;
  const capIndex = cap ? views.findIndex((v) => v.name === cap.view) : -1;
  // once per frame, for every pass any view runs
  const ran = new Set<GraphPass<V>>();
  for (const plan of plans) for (const p of plan) ran.add(p);
  // F3 (Q-F38 b): compute nodes are timed as `compute/<pass>` (two stamps on their own passes)
  let computes = 0;
  for (const p of ran) if (p.compute) computes++;
  beginTimersFrame(
    timers,
    plans.reduce((n, p) => n + p.length + 1, 0) +
      (cap ? plans[capIndex]!.length : 0) +
      computes * 2,
  );
  const skipped = new Set<GraphPass<V>>();
  let threw = false;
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
    const rec = cap ? captureRecord(cap, p, 'compute') : null;
    const t0 = nowMs();
    try {
      const label = `compute/${p.name}`;
      const inner = rec ? recordingEncoder(encoder, rec) : encoder;
      p.compute(timedComputeEncoder(timers, inner, label), frame, device);
    } catch (err) {
      failGraphPass(g, p, 'compute', err);
      threw = true;
      skipped.add(p);
      if (rec) rec.error = errorText(err);
    }
    const ms = nowMs() - t0;
    recordTimerCpu(timers, `compute/${p.name}`, ms);
    if (rec) rec.cpuMs += ms;
  }

  views.forEach((v, vi) => {
    const plan = plans[vi]!.filter((p) => !skipped.has(p));
    const size = renderSize(v);
    const activeRect = viewActiveRect(v);
    g.lastActive?.set(v.name, { active: activeRect, size });
    const viewRun = (g.viewRuns.get(v.name) ?? 0) + 1;
    g.viewRuns.set(v.name, viewRun);
    const used = new Set<string>();
    for (const p of plan) for (const n of [...(p.reads ?? []), ...(p.writes ?? [])]) used.add(n);
    const handles = allocateHandles(g, v, size, used);
    const capturing = cap !== null && v.name === cap.view;
    if (capturing) planCapture(g, cap, plan, handles, size, activeRect);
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
      return { device, view: v, renderSize: size, activeRect, frame, viewRun, resources };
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
        if (capturing) captureRecord(cap, p, null).error = errorText(err);
      }
    }
    markTimer(timers, encoder, null);
    for (const p of ok) {
      if (g.errors_.get(p.name)?.disabled) continue; // failed in an earlier view this frame
      // G1d: no draw, no GPU work: no marker either. A marker is a compute pass on the GPU, and
      // the marker layout of the frame moves the Apple GPU stamps: one marker more before
      // `game/sdf-objects` (a no-op stage-3 pass) made it read ~1 ms whatever its cost, the cost
      // landing on other passes (sdf.spec A5; same effect as the compute markers, see
      // timedComputeEncoder in timers.ts)
      const encode = p.encode?.bind(p);
      if (!encode) continue;
      const rec = capturing ? captureRecord(cap, p, 'encode') : null;
      const t0 = nowMs();
      try {
        encode(rec ? recordingEncoder(encoder, rec, cap!.viewNames) : encoder, ctxs.get(p)!);
      } catch (err) {
        failGraphPass(g, p, 'encode', err);
        threw = true;
        if (rec) rec.error = errorText(err);
      }
      const label = `${v.name}/${p.name}`;
      const ms = nowMs() - t0;
      recordTimerCpu(timers, label, ms);
      markTimer(timers, encoder, label);
      if (rec) {
        rec.cpuMs += ms;
        // after the pass's marker, then a marker of its own: the blit is not timed as a pass
        if (encodeCaptureSnapshots(cap!, p, rec, encoder, handles, device))
          markTimer(timers, encoder, null);
      }
    }
  });
  if (threw) for (const v of views) g.viewRuns.set(v.name, g.viewRuns.get(v.name)! + 1);
  endTimersFrame(timers, encoder);
  if (cap) {
    cap.executeMs = nowMs() - cap.t0;
    cap.executed = true;
  }
}

// ---- frame capture (D401) ----

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Capture the next frame that runs `req.view` (default: the frame's first view): the pass list
 * with counters and resources, and a snapshot after each pass (capture.ts). Resolves after that
 * frame's GPU work and the readback finished; rejects on device loss / `destroyGraph`. One
 * capture at a time.
 */
export function requestGraphCapture<V>(
  g: RenderGraph<V>,
  req: CaptureRequest = {},
): Promise<GraphCapture> {
  if (g.capture_ || g.recording_)
    return Promise.reject(new Error('a frame capture is already in progress'));
  return new Promise<GraphCapture>((resolve, reject) => {
    const pending: PendingCapture = { ready: false, req, resolve, reject };
    g.capture_ = pending;
    // the blit pipelines compile off the frame path; the next frame after that takes the capture
    const prepared = g.device ? prepareCaptureBlitter(g.device) : null;
    if (!prepared) pending.ready = true;
    else
      prepared.then(
        () => void (pending.ready = true),
        (e: unknown) => {
          if (g.capture_ === pending) g.capture_ = null;
          reject(e instanceof Error ? e : new Error(String(e)));
        },
      );
  });
}

/** Drop a requested / running capture (its promise rejects with `why`). */
export function cancelGraphCapture<V>(g: RenderGraph<V>, why: string): void {
  const p = g.capture_ ?? g.recording_;
  g.capture_ = null;
  g.recording_ = null;
  p?.reject(new Error(why));
}

/** Is a capture requested or running? */
export function graphCapturePending<V>(g: RenderGraph<V>): boolean {
  return g.capture_ !== null || g.recording_ !== null;
}

function beginCapture<V>(
  g: RenderGraph<V>,
  views: readonly View<V>[],
  frame: FrameInfo,
): ActiveCapture | null {
  const p = g.capture_!;
  if (!p.ready) return null;
  const name = p.req.view ?? views[0]?.name;
  if (name === undefined || !views.some((v) => v.name === name)) return null; // not this frame
  g.capture_ = null;
  const only = !!p.req.only;
  const cap: ActiveCapture = {
    ...p,
    view: name,
    frame: { ...frame },
    t0: nowMs(),
    recs: new Map(),
    candidates: new Map(),
    budget: createSnapshotBudget([], 0),
    taken: [],
    skipped: [],
    scratch: createSnapshotScratch(),
    maxBytes: p.req.maxBytes ?? (only ? CAPTURE_FULL_MAX_BYTES : CAPTURE_MAX_BYTES),
    height: p.req.snapshotHeight ?? (only ? Infinity : CAPTURE_SNAPSHOT_HEIGHT),
    baselineSpanMs: g.frameSpan.ms,
    viewNames: new Map(),
    renderSize: { width: 0, height: 0 },
    executeMs: 0,
    executed: false,
    finishing: false,
  };
  g.recording_ = cap;
  return cap;
}

function captureRecord(
  cap: ActiveCapture,
  p: GraphPass<unknown>,
  phase: 'compute' | 'encode' | null,
): CaptureRecord {
  let r = cap.recs.get(p);
  if (!r) cap.recs.set(p, (r = { ...createPassRecording(), phases: new Set(), cpuMs: 0 }));
  if (phase) r.phases.add(phase);
  return r;
}

/** Name every texture view of the captured view (attachments -> resource names). */
function captureViewNames(handles: Map<string, TextureHandle | BufferHandle>): Map<object, string> {
  const out = new Map<object, string>();
  for (const [name, h] of handles) {
    if (h.kind !== 'texture') continue;
    out.set(h.view, name);
    for (let m = 0; m < h.mipLevelCount; m++)
      out.set(h.mip(m), h.mipLevelCount > 1 ? `${name} (mip ${m})` : name);
  }
  return out;
}

function planCapture<V>(
  g: RenderGraph<V>,
  cap: ActiveCapture,
  plan: readonly GraphPass<V>[],
  handles: Map<string, TextureHandle | BufferHandle>,
  size: { width: number; height: number },
  active: ActiveRect = activeRectOf(size),
): void {
  cap.renderSize = { ...size };
  cap.viewNames = captureViewNames(handles);
  const all: SnapshotCandidate[] = [];
  const only = cap.req.only;
  for (const p of plan) {
    if (!p.encode) continue;
    const targets = only
      ? only.pass === p.name
        ? [only.resource]
        : []
      : [mainTarget(p, g.decls), ...(cap.req.extraTargets?.(p as GraphPass) ?? [])];
    const seen = new Set<string>();
    const list: SnapshotCandidate[] = [];
    targets.forEach((t, i) => {
      if (t === null || seen.has(t)) return;
      seen.add(t);
      const refusal = snapshotRefusal(g.decls.get(t));
      const h = handles.get(t);
      if (refusal || !h || h.kind !== 'texture') {
        cap.skipped.push({ pass: p.name, resource: t, reason: refusal ?? 'buffer' });
        return;
      }
      const crop = activeCrop(g.decls.get(t), h, active, size);
      const c = snapshotCandidate(
        {
          pass: p.name,
          resource: t,
          srcWidth: h.width,
          srcHeight: h.height,
          main: i === 0,
          ...(crop ? { cropWidth: crop.width, cropHeight: crop.height } : {}),
        },
        cap.height,
      );
      list.push(c);
      all.push(c);
    });
    if (list.length) cap.candidates.set(p.name, list);
  }
  cap.budget = createSnapshotBudget(all, cap.maxBytes);
}

/**
 * T419b: the part of a view-relative texture the view drew into (its active rect at the
 * texture's scale); null = the whole texture (full rect, or an absolute-size texture).
 */
export function activeCrop(
  decl: ResourceDecl | undefined,
  h: { width: number; height: number },
  active: ActiveRect,
  size: { width: number; height: number },
): { width: number; height: number } | null {
  if (decl?.kind === 'texture' && decl.size && !('scale' in decl.size)) return null;
  if (isFullRect(active, size)) return null;
  return activeSizeOf(active, size, h);
}

/** The pass's planned snapshots into staging buffers. True when any was recorded. */
function encodeCaptureSnapshots<V>(
  cap: ActiveCapture,
  p: GraphPass<V>,
  rec: CaptureRecord,
  encoder: GPUCommandEncoder,
  handles: Map<string, TextureHandle | BufferHandle>,
  device: GPUDevice,
): boolean {
  const list = cap.candidates.get(p.name);
  if (!list) return false;
  let any = false;
  const work = recordedWork(rec);
  for (const plan of list) {
    // an extra target the pass did not attach is unchanged: no snapshot (not listed either)
    if (!plan.main && (!work || !attachedTarget(rec, plan.resource))) continue;
    if (!takeSnapshotBudget(cap.budget, plan, plan.main && !work)) {
      cap.skipped.push({
        pass: plan.pass,
        resource: plan.resource,
        reason: work ? 'budget' : 'no-work',
      });
      continue;
    }
    const h = handles.get(plan.resource);
    try {
      if (!h || h.kind !== 'texture') throw new Error('not a texture');
      const buffer = encodeSnapshot(
        captureBlitter(device),
        encoder,
        cap.scratch,
        h.texture,
        h.format,
        plan,
      );
      cap.taken.push({ plan, format: h.format, buffer });
      any = true;
    } catch {
      cap.skipped.push({ pass: plan.pass, resource: plan.resource, reason: 'error' });
      cap.budget.used -= plan.bytes;
    }
  }
  return any;
}

function captureResource<V>(
  g: RenderGraph<V>,
  handles: Map<string, TextureHandle | BufferHandle> | undefined,
  name: string,
): CaptureResource {
  const d = g.decls.get(name);
  const h = handles?.get(name);
  if (d?.kind === 'buffer') return { name, kind: 'buffer', size: d.size };
  const out: CaptureResource = { name, kind: 'texture', format: d?.format ?? DEFAULT_COLOR_FORMAT };
  if (d?.external) out.external = true;
  if (h?.kind === 'texture') {
    out.format = h.format;
    out.width = h.width;
    out.height = h.height;
    out.mips = h.mipLevelCount;
  }
  return out;
}

function mergeSource(a?: PassSource, b?: PassSource): PassSource | null {
  if (!a && !b) return null;
  const wgsl = [...new Set([...(a?.wgsl ?? []), ...(b?.wgsl ?? [])])];
  const functions = [...new Set([...(a?.functions ?? []), ...(b?.functions ?? [])])];
  const files = [...new Set([...(a?.files ?? []), ...(b?.files ?? [])])];
  return {
    ...(wgsl.length ? { wgsl } : {}),
    ...(functions.length ? { functions } : {}),
    ...(files.length ? { files } : {}),
  };
}

/** After the captured frame's submit: wait for the GPU, read the snapshots back, resolve. */
async function finishCapture<V>(
  g: RenderGraph<V>,
  cap: ActiveCapture,
  queue?: Pick<GPUQueue, 'onSubmittedWorkDone'>,
): Promise<void> {
  releaseSnapshotTextures(cap.scratch);
  const timings = g.timers_ ? passTimerStats(g.timers_) : {};
  const handles = g.lastHandles.get(cap.view);
  const submitted = nowMs();
  let frameSpanMs: number | null = null;
  if (queue) {
    await queue.onSubmittedWorkDone();
    frameSpanMs = nowMs() - submitted;
  }
  // RV02: cancelled (timeout / device loss / destroy: `recording_` cleared, the promise already
  // rejected) or superseded: no readback of up to 96 MB into nobody; the staging buffers go
  const gone = () => g.recording_ !== cap;
  const dropFrom = (i: number) => {
    for (const t of cap.taken.slice(i)) {
      try {
        t.buffer.destroy();
      } catch {
        // (device lost)
      }
    }
  };
  if (gone()) {
    dropFrom(0);
    return;
  }
  const t0 = nowMs();
  const snapshots: CaptureSnapshot[] = [];
  const index = new Map<string, number[]>();
  // one buffer at a time: each map + copy is its own task (no long stall of the output loop)
  for (const [i, t] of cap.taken.entries()) {
    if (gone()) {
      dropFrom(i); // cancelled during the readback
      return;
    }
    try {
      const data = await readSnapshotBuffer(t.buffer, t.plan.width, t.plan.height);
      const list = index.get(t.plan.pass) ?? [];
      list.push(snapshots.length);
      index.set(t.plan.pass, list);
      snapshots.push({
        pass: t.plan.pass,
        resource: t.plan.resource,
        format: t.format,
        srcWidth: t.plan.srcWidth,
        srcHeight: t.plan.srcHeight,
        width: t.plan.width,
        height: t.plan.height,
        data,
      });
    } catch {
      cap.skipped.push({ pass: t.plan.pass, resource: t.plan.resource, reason: 'error' });
    }
  }
  if (g.recording_ === cap) g.recording_ = null;
  const passes: CapturePass[] = [];
  for (const p of g.list) {
    const r = cap.recs.get(p as GraphPass<unknown>);
    if (!r) continue;
    const t = timings[`${cap.view}/${p.name}`];
    passes.push({
      index: passes.length,
      name: p.name,
      queue: p.queue,
      phases: (['compute', 'encode'] as const).filter((x) => r.phases.has(x)),
      gpuMs: t?.gpuMs ?? null,
      gpuMsRaw: t?.gpuMsRaw ?? null,
      cpuMs: r.cpuMs,
      reads: (p.reads ?? []).map((n) => captureResource(g, handles, n)),
      writes: (p.writes ?? []).map((n) => captureResource(g, handles, n)),
      counters: { ...r.counters },
      pipelines: [...r.pipelines].map((x) => pipelineInfo(x)),
      attachments: r.attachments,
      source: mergeSource(p.source, cap.req.source?.(p as GraphPass)),
      snapshots: index.get(p.name) ?? [],
      ...(r.error !== undefined ? { error: r.error } : {}),
    });
  }
  cap.resolve({
    view: cap.view,
    frameIndex: cap.frame.frameIndex,
    time: cap.frame.time,
    renderSize: cap.renderSize,
    queues: [...g.queues],
    passes,
    snapshots,
    skipped: cap.skipped,
    bytes: cap.budget.used,
    maxBytes: cap.maxBytes,
    snapshotHeight: cap.height,
    stats: {
      frameSpanMs,
      baselineSpanMs: cap.baselineSpanMs,
      executeMs: cap.executeMs,
      readbackMs: nowMs() - t0,
    },
  });
}

/**
 * Device recovery (decision 0011 #15): the GPU device was lost and a new one is in use. Keeps the
 * declarations and the passes in their places (the standard passes re-create their pipelines
 * when `ctx.device` changes); drops everything bound to the old device: resource pool, timers,
 * handles, and the failure state (a pass disabled by an encode throw gets another try).
 */
export function rebindGraph<V>(g: RenderGraph<V>, device: GPUDevice): void {
  cancelGraphCapture(g, 'device lost during the frame capture');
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
  const cap = g.recording_;
  if (cap && cap.executed && !cap.finishing) {
    cap.finishing = true;
    finishCapture(g, cap, queue).catch((e: unknown) => {
      if (g.recording_ === cap) g.recording_ = null;
      cap.reject(e instanceof Error ? e : new Error(String(e)));
    });
  }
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
  // T419b: without an explicit region only the active rect is read back
  const last = g.lastActive?.get(view);
  const crop =
    last &&
    (region?.mip ?? 0) === 0 &&
    region?.x === undefined &&
    region?.y === undefined &&
    region?.width === undefined &&
    region?.height === undefined
      ? activeCrop(g.decls.get(name), h, last.active, last.size)
      : null;
  return readTexture(requireGraphDevice(g), h.texture, crop ? { ...region, ...crop } : region);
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
  for (const p of g.list) p.releaseView?.(name);
}

export function destroyGraph<V>(g: RenderGraph<V>): void {
  cancelGraphCapture(g, 'render graph destroyed');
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
    passes: g.list.map((p) => {
      const err = g.errors_.get(p.name);
      const phases: Array<'compute' | 'encode'> = [];
      if (p.compute) phases.push('compute');
      if (p.encode) phases.push('encode');
      return {
        name: p.name,
        queue: p.queue,
        reads: [...(p.reads ?? [])],
        writes: [...(p.writes ?? [])],
        views: p.views ? [...p.views] : null,
        enabled: isGraphPassEnabled(g, p.name),
        failed: !!err?.disabled,
        phases,
        ...(err ? { error: { phase: err.phase, message: err.message, count: err.count } } : {}),
      };
    }),
    views: views.map((v) => ({
      name: v.name,
      resolution: { ...v.resolution },
      scale: v.scale ?? 1,
      renderSize: renderSize(v),
      queues: v.queues ? [...v.queues] : null,
      exclude: [...(v.exclude ?? [])],
      passes: planGraphView(g, v).map((p) => p.name),
      activeScale: v.activeScale ?? 1,
      active: viewActiveRect(v),
    })),
    issues: validateGraph(g, views),
  };
}
