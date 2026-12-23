/**
 * GPU side of one VFX lane: buffers, explicit bind group layouts, the fixed / generated WGSL
 * kernels, the output pipeline, and
 * throttled readback of the counters + timing. No canvas, no frame loop: the lane layer
 * (vfx-layer.ts, a stage-3 `Pass` in the transparent slot) calls `simulate` (the compute node:
 * once per frame, one compute pass per fixed step), `drawTransparent` (per view) and
 * `afterSubmit` with explicit inputs.
 */
import {
  beginLoadPass,
  buildPipeline,
  type CaptureTextures,
  type FrameTargets,
  type PipelineError,
  type ShaderMessage,
  type SharedUse,
} from '@render-riff/gpu-pass';
import {
  beginGBufferPass,
  beginShadowPass,
  gbufferColorTargets,
  type ShadowTargets,
} from '@render-riff/gpu-pass';
import { B, generateLaneShaders, EXT_GROUP, type LaneShaders, type SharedSlot } from '../codegen';
import {
  ARGS,
  ARGS_BYTES,
  COUNTER,
  COUNTERS_BYTES,
  LANE_FLAG,
  LANE_UNIFORM_BYTES,
  probeBytes,
  VFX_PARTICLE_BYTES,
  writeLaneUniform,
} from '../layout';
import { locateKernelMessage } from '../custom-module';
import {
  createLaneModel,
  LANE_MODEL_BYTES,
  LANE_MODEL_FLOATS,
  writeLaneModel,
  type LaneModel,
} from '../lane-model';
import type { ProbeColumn } from '../probe';
import { positionSource, type ResolvedEffect } from '../schema';
import { SLEEP_THRESHOLD } from '../spawn';
import { freeDrawCount } from '../free/world';
import {
  LaneTimer,
  type TimingSource,
  createLaneTimer,
  passWritesLaneTimer,
  afterPassLaneTimer,
  afterSubmitLaneTimer,
  disposeLaneTimer,
} from './timing';
import {
  TrailsGpu,
  type TrailsStats,
  allocTrailsGpu,
  kernelsTrailsGpu,
  renderDescTrailsGpu,
  setPipelineTrailsGpu,
  setRenderPipelineTrailsGpu,
  takeOverTrailsGpu,
  type TrailsKernel,
  kernelLayoutEntriesTrailsGpu,
  getStatsTrailsGpu,
  kernelResourcesTrailsGpu,
  beginFrameTrailsGpu,
  consumeTrailsGpu,
  sweepTrailsGpu,
  copyStatsTrailsGpu,
  encodeDrawTrailsGpu,
  afterSubmitTrailsGpu,
  disposeTrailsGpu,
} from './trails-gpu';

const READBACK_MS = 250; // 4 Hz

export interface LaneGpuStats {
  alive: number | null;
  spawned: number | null;
  requested: number | null;
  /** R416: particles killed for being non-finite / beyond the bound (cumulative; 4 Hz readback). */
  reseeded: number | null;
  ms: number | null;
  timing: TimingSource;
  /** Strip / GPU-event counters (lanes with a strip output only). */
  trails: TrailsStats | null;
  /** Set when the lane's capacity was clamped to the device's storage-buffer limit. */
  error: string | null;
}

/**
 * Most particles one lane can hold on `device`: the particle buffer (capacity x 64 B) is a single
 * storage binding, so it must fit maxStorageBufferBindingSize (default 128 MiB = 2,097,152
 * particles) and maxBufferSize. `capacity` itself only bounds the dispatch (VFX_MAX_CAPACITY).
 */
export function maxLaneCapacity(device: Pick<GPUDevice, 'limits'>): number {
  const l = device.limits;
  const bytes = Math.min(
    l?.maxStorageBufferBindingSize ?? Number.POSITIVE_INFINITY,
    l?.maxBufferSize ?? Number.POSITIVE_INFINITY,
  );
  return Math.max(1, Math.floor(bytes / VFX_PARTICLE_BYTES));
}

/** Most fixed steps one `simulate` call records (staging slots); the host's catch-up cap is 2. */
export const MAX_SIM_STEPS = 8;

/** One fixed step of a lane (decided on the CPU by the LaneController). */
export interface LaneStepInput {
  /** false = the lane sleeps this step: no dispatch. */
  run: boolean;
  /** Host time of the step (seconds; the last step of a frame is the frame's time). */
  time: number;
  spawnRequest: number;
}

/** What the lane's compute node gets: `steps.length` fixed steps of `fixedDt`, game camera. */
export interface LaneSimInput {
  fixedDt: number;
  throttle: number;
  steps: readonly LaneStepInput[];
  /** Game camera buffer (spawn reads it; draws use their own view's buffer). */
  camera: GPUBuffer;
  /** Host capture textures (@render-riff/gpu-pass); null until RGB + depth + pose are live. */
  capture: CaptureTextures | null;
}

interface ExtKernel {
  name: 'post' | 'spawn';
  slots: SharedSlot[];
  layout: GPUBindGroupLayout;
  cache: { key: GPUBuffer[]; group: GPUBindGroup } | null;
}

// GPUShaderStage flag values (spec constants), local so the module also loads in Node tests.
const C = 0x4; // COMPUTE
const V = 0x1;
// VERTEX

/** VX3: build the lane with the probe kernels, its rows on slots 0, stride, 2 x stride, ... */
export type LaneProbeOptions = { stride: number };

/** The probe side of a lane built with `LaneProbeOptions` (probe.ts reads `read`). */
export type LaneProbe = {
  buffer: GPUBuffer;
  bytes: number;
  stride: number;
  columns: readonly ProbeColumn[];
  /** The last copy that arrived and the lane frame it shows; null = none yet. */
  read: { frame: number; bytes: ArrayBuffer } | null;
};

export type LaneGpu = {
  shaders: LaneShaders;
  cap: number;
  particles: GPUBuffer;
  counters: GPUBuffer;
  /** The 4 Hz readback: the counters, then the probe buffer when the lane has one. */
  countersRead: GPUBuffer;
  /** VX3: only while the lane's value table is open. */
  probe: LaneProbe | null;
  /** VX3: probe buffer copies recorded so far, carried across rebuilds (e2e: 0 while closed). */
  probeCopies: number;
  args: GPUBuffer;
  dead: GPUBuffer;
  alive: [GPUBuffer, GPUBuffer];
  laneBuf: GPUBuffer;
  /**
   * Per-step uniform staging: one slot per fixed step, copied into `laneBuf` inside the encoder
   * right before that step's compute pass (queue.writeBuffer would land before ALL steps).
   */
  laneStage: GPUBuffer;
  readonly laneData: ArrayBuffer;
  /** The lane's world transform, read by the draws only (`writeModelLaneGpu`; starts identity). */
  modelBuf: GPUBuffer;
  timer: LaneTimer;
  trails: TrailsGpu | null;
  sampler: GPUSampler;
  layouts: {
    fixed: GPUBindGroupLayout;
    post: GPUBindGroupLayout;
    spawn: GPUBindGroupLayout;
    render: GPUBindGroupLayout;
  };
  prepareP: GPUComputePipeline;
  finalizeP: GPUComputePipeline;
  postP: GPUComputePipeline;
  spawnP: GPUComputePipeline;
  renderP: { key: string; pipeline: GPURenderPipeline } | null;
  /** T414: the G-buffer pipeline of an opaque output (lit voxels). */
  renderLitP: { key: string; pipeline: GPURenderPipeline } | null;
  /** T415: the depth-only shadow-map pipeline of an opaque output (lit voxels cast shadows). */
  renderShadowP: { key: string; pipeline: GPURenderPipeline } | null;
  /**
   * Holders of the particle pool (particles, counters, args, dead / alive lists): every LaneGpu
   * that adopted it shares this object; the last dispose destroys the buffers.
   */
  poolRef: { n: number };
  /** G1a: the lane whose pool this one adopted, until the swap takes its position over. */
  adoptedFrom: LaneGpu | null;
  fixedBind: GPUBindGroup;
  computeCache: {
    camera: GPUBuffer;
    post: [GPUBindGroup, GPUBindGroup];
  } | null;
  /** render[i] draws alive list i; one entry per view camera buffer. */
  readonly renderCache: Map<GPUBuffer, [GPUBindGroup, GPUBindGroup]>;
  spawnCache: { key: unknown[]; groups: [GPUBindGroup, GPUBindGroup] } | null;
  /** Group 1 (EXT_GROUP: Trails + shared buffers) per kernel that binds any; null = none. */
  extK: {
    post: ExtKernel | null;
    spawn: ExtKernel | null;
  };
  readonly fallbacks: Map<string, GPUBuffer>;
  /** G2c: 1x1 stand-ins bound when the position source reads no capture (`noCapture`). */
  noCapture: { textures: GPUTexture[]; views: CaptureTextures } | null;
  /** Index of the alive list the last finalize published (the one drawn). */
  cur: number;
  frame: number;
  /** The lane's last simulated step ran (awake): it draws. */
  running: boolean;
  /**
   * Throttle of the uniform the draws read (NaN: this lane's buffer was not written yet). FU3: a
   * lane whose Throttle is its drawn count (`OutputFreePoint`) also follows it between steps.
   */
  drawThrottle: number;
  /** `time` / `dt` of the last step recorded: a uniform written between steps repeats them. */
  drawTime: number;
  drawDt: number;
  /** At least one step was recorded: the alive list / args hold a drawable state. */
  simulated: boolean;
  /** `now()` when the lane last ran a step (-Infinity: never). */
  ranAt: number;
  lastReadback: number;
  readbackDue: boolean;
  mapping: boolean;
  dead_: boolean;
  capacityError: string | null;
  stats: LaneGpuStats;
  /** R416 `particles.reset`: the next simulated step kills every alive particle (LANE_FLAG.reset). */
  resetPending: boolean;
  readonly device: GPUDevice;
  readonly effect: ResolvedEffect;
  readonly now: () => number;
  readonly sharedUses: ReadonlyMap<string, SharedUse>;
};

export function createLaneGpu(
  device: GPUDevice,
  effect: ResolvedEffect,
  now: () => number = () => performance.now(),
  sharedUses: ReadonlyMap<string, SharedUse> = new Map(),
  probe: LaneProbeOptions | null = null,
): LaneGpu {
  const self = allocLaneGpu(device, effect, now, sharedUses, null, null, probe);
  const compute = (name: string, code: string, layout: GPUBindGroupLayout, ext: ExtKernel | null) =>
    device.createComputePipeline(
      computeDescLaneGpu(
        self,
        name,
        device.createShaderModule({ label: `vfx:${effect.def.id} ${name}`, code }),
        layout,
        ext,
      ),
    );
  self.prepareP = compute('prepare', self.shaders.prepare, self.layouts.fixed, null);
  self.finalizeP = compute('finalize', self.shaders.finalize, self.layouts.fixed, null);
  self.postP = compute('post', self.shaders.post, self.layouts.post, self.extK.post);
  self.spawnP = compute('spawn', self.shaders.spawn, self.layouts.spawn, self.extK.spawn);
  if (self.trails)
    for (const k of kernelsTrailsGpu(self.trails)) {
      const module = device.createShaderModule({
        label: `vfx:${effect.def.id} ${k.name}`,
        code: k.code,
      });
      setPipelineTrailsGpu(self.trails, k.name, device.createComputePipeline(k.desc(module)));
    }
  return self;
}

function computeDescLaneGpu(
  self: LaneGpu,
  name: string,
  module: GPUShaderModule,
  layout: GPUBindGroupLayout,
  ext: ExtKernel | null,
): GPUComputePipelineDescriptor {
  return {
    label: `vfx:${self.effect.def.id} ${name}`,
    layout: self.device.createPipelineLayout({
      bindGroupLayouts: ext ? [layout, ext.layout] : [layout],
    }),
    compute: { module, entryPoint: 'main' },
  };
}

/** The pool buffers a rebuilt lane can adopt: the particle state and its lists. */
const POOL_KEYS = ['particles', 'counters', 'args', 'dead', 'alive'] as const;

/** Color / depth formats of a host's draw targets (one pipeline key). */
export type LaneTargetFormats = Pick<FrameTargets, 'colorFormat' | 'depthFormat'>;

/**
 * The draw pipelines a rebuilt lane creates up front (async), per host target the layer has drawn
 * into: the transparent output, the G-buffer (lit) output and the shadow-map depth pass.
 */
export interface LaneDrawFormats {
  /** The host is deferred: a lit lane draws into the G-buffer, not the transparent queue. */
  deferred?: boolean;
  transparent?: LaneTargetFormats | null;
  lit?: LaneTargetFormats | null;
  shadow?: GPUTextureFormat | null;
}

/** A rebuilt lane failed: `errors` has one entry per kernel, `<kernel>: <line>:<col> <message>`. */
/**
 * `kernels`: the raw result of every pipeline that failed (G2c: the stage-1 apply maps the post
 * kernel's WebGPU messages back to the user's text itself).
 */
export type LaneBuildError = Error & { errors: string[]; kernels: LaneKernelFailure[] };

/** One failed pipeline of a lane build (`buildPipeline`'s messages and pipeline error). */
export interface LaneKernelFailure {
  name: string;
  messages: readonly ShaderMessage[];
  pipelineError: PipelineError | null;
}

function laneBuildError(
  laneId: string,
  errors: string[],
  kernels: LaneKernelFailure[],
): LaneBuildError {
  return Object.assign(new Error(`lane ${laneId}: ${errors.join(' | ')}`), { errors, kernels });
}

/** The per-kernel messages of a failed build (`[message]` for any other error). */
export function buildErrorsOf(e: unknown): string[] {
  const errors = (e as Partial<LaneBuildError> | null)?.errors;
  if (Array.isArray(errors)) return errors;
  return [e instanceof Error ? e.message : String(e)];
}

/**
 * G1a (decision 0043 "G-S2 result"): build a lane with every compute pipeline and the draw
 * pipelines of `formats` created by `create*PipelineAsync`, so the frame that swaps it in never
 * waits for a shader compile. `adopt` = the lane whose particle pool the new lane shares (the
 * caller checked `keepParticlesLane`); the swap moves its position over (`takeOverLaneGpu`).
 * Throws a `LaneBuildError` with the compile / validation messages when a pipeline fails; then
 * nothing of the adopted lane is touched.
 */
export async function createLaneGpuAsync(
  device: GPUDevice,
  effect: ResolvedEffect,
  o: {
    now?: () => number;
    sharedUses?: ReadonlyMap<string, SharedUse>;
    adopt?: LaneGpu | null;
    formats?: LaneDrawFormats;
    /** Edit the generated kernels (tests: a kernel that does not compile). */
    patchShaders?: ((s: LaneShaders) => LaneShaders) | null;
    probe?: LaneProbeOptions | null;
  } = {},
): Promise<LaneGpu> {
  const now = o.now ?? (() => performance.now());
  const self = allocLaneGpu(
    device,
    effect,
    now,
    o.sharedUses ?? new Map(),
    o.adopt ?? null,
    o.patchShaders ?? null,
    o.probe ?? null,
  );
  type Built = { name: string; r: Awaited<ReturnType<typeof buildPipeline<GPUComputePipeline>>> };
  type BuiltR = {
    name: string;
    r: Awaited<ReturnType<typeof buildPipeline<GPURenderPipeline>>>;
  };
  const compute = (name: string, code: string, layout: GPUBindGroupLayout, ext: ExtKernel | null) =>
    buildPipeline(
      device,
      code,
      (m) => device.createComputePipelineAsync(computeDescLaneGpu(self, name, m, layout, ext)),
      now,
    ).then((r): Built => ({ name, r }));
  const render = (
    name: string,
    code: string,
    desc: (m: GPUShaderModule) => GPURenderPipelineDescriptor,
  ) =>
    buildPipeline(device, code, (m) => device.createRenderPipelineAsync(desc(m)), now).then(
      (r): BuiltR => ({ name, r }),
    );
  const builds = [
    compute('prepare', self.shaders.prepare, self.layouts.fixed, null),
    compute('finalize', self.shaders.finalize, self.layouts.fixed, null),
    compute('post', self.shaders.post, self.layouts.post, self.extK.post),
    compute('spawn', self.shaders.spawn, self.layouts.spawn, self.extK.spawn),
  ];
  // G1b: the Trails kernels (evPrepare / consume / sweep) are built async with the lane's
  const trailBuilds = (self.trails ? kernelsTrailsGpu(self.trails) : []).map((k) =>
    buildPipeline(device, k.code, (m) => device.createComputePipelineAsync(k.desc(m)), now).then(
      (r): Built => ({ name: `trails ${k.name}`, r }),
    ),
  );
  const f = o.formats ?? {};
  const t = f.transparent;
  const lit = self.shaders.renderLit;
  const draws: Promise<BuiltR>[] = [];
  if (t && !self.trails && !(f.deferred && lit))
    draws.push(render('render', self.shaders.render, (m) => renderDescLaneGpu(self, t, m)));
  const tr = self.trails;
  if (t && tr)
    draws.push(render('trails render', tr.shaders.render, (m) => renderDescTrailsGpu(tr, t, m)));
  if (lit && f.lit) {
    const l = f.lit;
    draws.push(render('render lit', lit, (m) => renderLitDescLaneGpu(self, l, m)));
  }
  if (lit && f.shadow) {
    const d = f.shadow;
    draws.push(render('shadow', lit, (m) => renderShadowDescLaneGpu(self, d, m)));
  }
  const done = await Promise.all(builds);
  const trailDone = await Promise.all(trailBuilds);
  const drawn = await Promise.all(draws);
  const kernels: Record<string, { code: string; modules: ResolvedEffect['update'] }> = {
    post: { code: self.shaders.post, modules: effect.update },
    spawn: { code: self.shaders.spawn, modules: effect.initialize },
  };
  const errors = [...done, ...trailDone, ...drawn].flatMap(({ name, r }) =>
    r.ok
      ? []
      : [`${name}: ${errorLines(r.messages, r.pipelineError?.message ?? 'failed', kernels[name])}`],
  );
  if (errors.length > 0) {
    disposeLaneGpu(self);
    const kernels = [...done, ...trailDone, ...drawn].flatMap(({ name, r }) =>
      r.ok ? [] : [{ name, messages: r.messages, pipelineError: r.pipelineError ?? null }],
    );
    throw laneBuildError(effect.def.id, errors, kernels);
  }
  const p = (name: string) => {
    const b = done.find((d) => d.name === name)!.r;
    if (!b.ok) throw new Error('unreachable');
    return b.pipeline;
  };
  self.prepareP = p('prepare');
  self.finalizeP = p('finalize');
  self.postP = p('post');
  self.spawnP = p('spawn');
  for (const { name, r } of trailDone)
    if (r.ok && tr)
      setPipelineTrailsGpu(tr, name.slice('trails '.length) as TrailsKernel, r.pipeline);
  for (const { name, r } of drawn) {
    if (!r.ok) continue;
    if (name === 'trails render' && t && tr)
      setRenderPipelineTrailsGpu(tr, formatKey(t), r.pipeline);
    if (name === 'render' && t) self.renderP = { key: formatKey(t), pipeline: r.pipeline };
    if (name === 'render lit' && f.lit)
      self.renderLitP = { key: formatKey(f.lit), pipeline: r.pipeline };
    if (name === 'shadow' && f.shadow) self.renderShadowP = { key: f.shadow, pipeline: r.pipeline };
  }
  return self;
}

/**
 * `<line>:<col> <message>` per compile error (the pipeline / validation message only without);
 * G2a: an error inside a custom module's functions is `<module file>:<line>: <message>` (the
 * module's line, `locateKernelMessage`).
 */
function errorLines(
  messages: readonly { type: string; lineNum: number; linePos: number; message: string }[],
  fallback: string,
  kernel?: { code: string; modules: ResolvedEffect['update'] },
): string {
  const e = messages.filter((m) => m.type === 'error');
  const one = (m: (typeof e)[number]) => {
    const at =
      kernel &&
      locateKernelMessage(
        kernel.code,
        kernel.modules.map((n) => n.block),
        m.lineNum,
        m.linePos,
      );
    return at ? `${at.path}:${at.line}: ${m.message}` : `${m.lineNum}:${m.linePos} ${m.message}`;
  };
  return e.length > 0 ? e.map(one).join('; ') : fallback;
}

const formatKey = (t: LaneTargetFormats): string => `${t.colorFormat}/${t.depthFormat}`;

/** The formats the lane's draw pipelines were made for (what a rebuild should create up front). */
export function drawFormatsLaneGpu(self: LaneGpu): {
  transparent: string | null;
  lit: string | null;
  shadow: string | null;
} {
  return {
    transparent: self.renderP?.key ?? null,
    lit: self.renderLitP?.key ?? null,
    shadow: self.renderShadowP?.key ?? null,
  };
}

/**
 * At the frame boundary that swaps `next` in: when `next` adopted a pool, the pool's position
 * (current alive list, frame counter, drawable state, a pending reset, the Trails event parity)
 * moves over from the lane
 * it adopted. Taken at the swap, not at build start: that lane kept simulating while `next`
 * compiled. Returns whether a pool was taken over.
 */
export function takeOverLaneGpu(next: LaneGpu): boolean {
  const prev = next.adoptedFrom;
  if (!prev) return false;
  next.adoptedFrom = null;
  next.cur = prev.cur;
  next.frame = prev.frame;
  next.simulated = prev.simulated;
  next.running = prev.running;
  next.ranAt = prev.ranAt;
  next.drawTime = prev.drawTime;
  next.drawDt = prev.drawDt;
  next.resetPending = prev.resetPending;
  next.probeCopies = prev.probeCopies;
  // the pool's counts hold until the new lane's first readback
  const { alive, spawned, requested, reseeded } = prev.stats;
  next.stats = { ...next.stats, alive, spawned, requested, reseeded };
  if (next.trails) takeOverTrailsGpu(next.trails);
  return true;
}

/** Everything of a lane but its compute pipelines (`adopt`: take over that lane's pool). */
function allocLaneGpu(
  device: GPUDevice,
  effect: ResolvedEffect,
  now: () => number,
  sharedUses: ReadonlyMap<string, SharedUse>,
  adopt: LaneGpu | null,
  patchShaders: ((s: LaneShaders) => LaneShaders) | null,
  probe: LaneProbeOptions | null,
): LaneGpu {
  const self = {
    laneData: new ArrayBuffer(LANE_UNIFORM_BYTES),
    renderP: null,
    renderLitP: null,
    renderShadowP: null,
    adoptedFrom: adopt,
    computeCache: null,
    renderCache: new Map<GPUBuffer, [GPUBindGroup, GPUBindGroup]>(),
    spawnCache: null,
    fallbacks: new Map<string, GPUBuffer>(),
    noCapture: null,
    cur: 0,
    frame: 0,
    running: false,
    simulated: false,
    drawThrottle: NaN,
    drawTime: 0,
    drawDt: 0,
    ranAt: -Infinity,
    lastReadback: -Infinity,
    readbackDue: false,
    mapping: false,
    dead_: false,
    resetPending: false,
    probe: null,
    probeCopies: 0,
    device,
    effect,
    now,
    sharedUses,
  } as LaneGpu;
  const label = `vfx:${effect.def.id}`;
  const wanted = effect.def.capacity;
  const maxCap = maxLaneCapacity(device);
  self.cap = Math.min(wanted, maxCap);
  self.capacityError =
    self.cap < wanted
      ? `lane ${effect.def.id}: capacity ${wanted} needs ${wanted * VFX_PARTICLE_BYTES} B but the device allows ${maxCap * VFX_PARTICLE_BYTES} B per storage binding; clamped to ${self.cap}`
      : null;
  if (self.capacityError) console.warn(`[vfx] ${self.capacityError}`);
  self.shaders = generateLaneShaders(effect, { probe: probe !== null });
  if (patchShaders) self.shaders = patchShaders(self.shaders);
  const buf = (name: string, size: number, usage: number) =>
    device.createBuffer({ label: `${label} ${name}`, size, usage });
  const S = GPUBufferUsage.STORAGE;
  const D = GPUBufferUsage.COPY_DST;
  if (adopt) {
    // The pool is shared; where the last step left it moves over at the swap (takeOverLaneGpu).
    if (adopt.cap !== self.cap) throw new Error(`adopt: capacity ${adopt.cap} != ${self.cap}`);
    if (!adopt.trails !== !self.shaders.trails)
      throw new Error("adopt: a Trails lane adopts only a Trails lane's pool");
    for (const k of POOL_KEYS) (self as Record<string, unknown>)[k] = adopt[k];
    self.poolRef = adopt.poolRef;
    self.poolRef.n++;
  } else {
    self.poolRef = { n: 1 };
    self.particles = buf(
      'particles',
      self.cap * VFX_PARTICLE_BYTES,
      S | D | GPUBufferUsage.COPY_SRC,
    );
    self.counters = buf('counters', COUNTERS_BYTES, S | D | GPUBufferUsage.COPY_SRC);
    self.args = buf('args', ARGS_BYTES, S | D | GPUBufferUsage.INDIRECT);
    self.dead = buf('dead', self.cap * 4, S | D);
    self.alive = [
      buf('alive A', self.cap * 4, S | D | GPUBufferUsage.COPY_SRC),
      buf('alive B', self.cap * 4, S | D | GPUBufferUsage.COPY_SRC),
    ];
  }
  const columns = self.shaders.probe;
  if (probe && columns) {
    const bytes = probeBytes(columns.length);
    const buffer = buf('probe', bytes, S | D | GPUBufferUsage.COPY_SRC);
    self.probe = { buffer, bytes, stride: 0, columns, read: null };
    setProbeStrideLaneGpu(self, probe.stride);
  }
  self.countersRead = buf(
    'counters read',
    COUNTERS_BYTES + (self.probe?.bytes ?? 0),
    GPUBufferUsage.MAP_READ | D,
  );
  self.laneBuf = buf('lane', LANE_UNIFORM_BYTES, GPUBufferUsage.UNIFORM | D);
  self.laneStage = buf(
    'lane stage',
    LANE_UNIFORM_BYTES * MAX_SIM_STEPS,
    GPUBufferUsage.COPY_SRC | D,
  );
  self.modelBuf = buf('model', LANE_MODEL_BYTES, GPUBufferUsage.UNIFORM | D);
  writeModelLaneGpu(self, createLaneModel());
  self.timer = createLaneTimer(device, label);
  self.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  self.stats = {
    alive: 0,
    spawned: 0,
    requested: 0,
    reseeded: 0,
    ms: null,
    timing: self.timer.source,
    trails: null,
    error: self.capacityError,
  };
  if (!adopt) {
    const deadInit = new Uint32Array(self.cap);
    for (let i = 0; i < self.cap; i++) deadInit[i] = self.cap - 1 - i;
    device.queue.writeBuffer(self.dead, 0, deadInit);
    const counters = new Uint32Array(COUNTERS_BYTES / 4);
    counters[COUNTER.dead] = self.cap;
    device.queue.writeBuffer(self.counters, 0, counters);
    device.queue.writeBuffer(self.args, 0, new Uint32Array(ARGS_BYTES / 4));
  }
  const uni = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({
    binding,
    visibility,
    buffer: { type: 'uniform' },
  });
  const sto = (binding: number, readOnly = false, visibility = C): GPUBindGroupLayoutEntry => ({
    binding,
    visibility,
    buffer: { type: readOnly ? 'read-only-storage' : 'storage' },
  });
  const bgl = (name: string, entries: GPUBindGroupLayoutEntry[]) =>
    device.createBindGroupLayout({ label: `${label} ${name}`, entries });
  const probeEntries = self.probe ? [sto(B.probe)] : [];
  const poolEntries = [
    ...probeEntries,
    uni(B.cam, C),
    uni(B.lane, C),
    sto(B.particles),
    sto(B.counters),
    sto(B.dead),
    sto(B.aliveNext),
  ];
  self.layouts = {
    fixed: bgl('fixed', [uni(B.lane, C), sto(B.counters), sto(B.args)]),
    post: bgl('post', [...poolEntries, sto(B.aliveCur)]),
    spawn: bgl('spawn', [
      ...poolEntries,
      { binding: B.depth, visibility: C, texture: { sampleType: 'unfilterable-float' } },
      // r8unorm, raw level / 255 (@render-riff/gpu-pass CaptureTextures.confidence)
      { binding: B.confidence, visibility: C, texture: { sampleType: 'float' } },
      { binding: B.mask, visibility: C, texture: { sampleType: 'float' } },
      { binding: B.rgb, visibility: C, texture: { sampleType: 'float' } },
      { binding: B.sampler, visibility: C, sampler: { type: 'filtering' } },
    ]),
    render: bgl('render', [
      uni(B.cam, V),
      uni(B.lane, V),
      sto(B.particles, true, V),
      sto(B.aliveCur, true, V),
      uni(B.model, V),
    ]),
  };
  // G1b: an adopted pool brings its strip ring + event buffers (allocTrailsGpu checks the sizes)
  self.trails = self.shaders.trails
    ? allocTrailsGpu(
        device,
        label,
        self.shaders.trails,
        self.laneBuf,
        self.args,
        self.modelBuf,
        adopt?.trails ?? null,
      )
    : null;
  const extKernel = (name: 'post' | 'spawn'): ExtKernel | null => {
    const slots = self.shaders.shared[name];
    const trail = (self.trails ? kernelLayoutEntriesTrailsGpu(self.trails, name) : undefined) ?? [];
    if (slots.length === 0 && trail.length === 0) return null;
    return {
      name,
      slots,
      layout: bgl(`${name} ext`, [
        ...trail,
        ...slots.map(({ binding, use }) =>
          use.kind === 'uniform' ? uni(binding, C) : sto(binding),
        ),
      ]),
      cache: null,
    };
  };
  self.extK = { post: extKernel('post'), spawn: extKernel('spawn') };
  self.fixedBind = device.createBindGroup({
    layout: self.layouts.fixed,
    entries: [
      { binding: B.lane, resource: { buffer: self.laneBuf } },
      { binding: B.counters, resource: { buffer: self.counters } },
      { binding: B.args, resource: { buffer: self.args } },
    ],
  });
  return self;
}

/**
 * R416 `particles.reset`: the next simulated step's post kernel kills every alive particle (the
 * normal kill path: dead stack, trails strip end); the spawn kernel refills at the lane's rate.
 */
export function resetLaneGpu(self: LaneGpu): void {
  self.resetPending = true;
}

/**
 * Upload the lane's world transform. A queue write: it holds for every draw of the next submit,
 * whichever view or queue encodes it.
 */
export function writeModelLaneGpu(self: LaneGpu, m: LaneModel): void {
  if (self.dead_) return;
  const data = new Float32Array(LANE_MODEL_FLOATS);
  writeLaneModel(data, m);
  self.device.queue.writeBuffer(self.modelBuf, 0, data);
}

export function getStatsLaneGpu(self: LaneGpu): LaneGpuStats {
  return {
    ...self.stats,
    ms: self.timer.ms,
    trails: (self.trails ? getStatsTrailsGpu(self.trails) : undefined) ?? null,
    error: self.capacityError,
  };
}

export function capacityLaneGpu(self: LaneGpu): number {
  return self.cap;
}

/**
 * VX3: put the probe rows on slots 0, stride, 2 x stride, ... The rows start empty (what the old
 * slots left would read as particles of the new ones).
 */
export function setProbeStrideLaneGpu(self: LaneGpu, stride: number): void {
  const p = self.probe;
  if (!p || self.dead_ || p.stride === stride) return;
  p.stride = stride;
  p.read = null;
  const data = new Uint32Array(p.bytes / 4);
  data[0] = stride;
  self.device.queue.writeBuffer(p.buffer, 0, data);
}

const probeEntriesLaneGpu = (self: LaneGpu): GPUBindGroupEntry[] =>
  self.probe ? [{ binding: B.probe, resource: { buffer: self.probe.buffer } }] : [];

// --- frame ------------------------------------------------------------------

function computeBindsLaneGpu(self: LaneGpu, camera: GPUBuffer) {
  if (self.computeCache?.camera === camera) return self.computeCache;
  const d = self.device;
  const pool = (next: GPUBuffer) => [
    ...probeEntriesLaneGpu(self),
    { binding: B.cam, resource: { buffer: camera } },
    { binding: B.lane, resource: { buffer: self.laneBuf } },
    { binding: B.particles, resource: { buffer: self.particles } },
    { binding: B.counters, resource: { buffer: self.counters } },
    { binding: B.dead, resource: { buffer: self.dead } },
    { binding: B.aliveNext, resource: { buffer: next } },
  ];
  const pair = <T>(f: (cur: GPUBuffer, next: GPUBuffer) => T): [T, T] => [
    f(self.alive[0], self.alive[1]),
    f(self.alive[1], self.alive[0]),
  ];
  self.computeCache = {
    camera,
    post: pair((cur, next) =>
      d.createBindGroup({
        layout: self.layouts.post,
        entries: [...pool(next), { binding: B.aliveCur, resource: { buffer: cur } }],
      }),
    ),
  };
  return self.computeCache;
}

/** Draw bind groups for one view's camera buffer (render[i] draws alive list i). */
function renderBindsLaneGpu(self: LaneGpu, camera: GPUBuffer): [GPUBindGroup, GPUBindGroup] {
  let r = self.renderCache.get(camera);
  if (!r) {
    const make = (cur: GPUBuffer) =>
      self.device.createBindGroup({
        layout: self.layouts.render,
        entries: [
          { binding: B.cam, resource: { buffer: camera } },
          { binding: B.lane, resource: { buffer: self.laneBuf } },
          { binding: B.particles, resource: { buffer: self.particles } },
          { binding: B.aliveCur, resource: { buffer: cur } },
          { binding: B.model, resource: { buffer: self.modelBuf } },
        ],
      });
    r = [make(self.alive[0]), make(self.alive[1])];
    self.renderCache.set(camera, r);
  }
  return r;
}

function spawnBindsLaneGpu(
  self: LaneGpu,
  camera: GPUBuffer,
  cap: CaptureTextures,
): [GPUBindGroup, GPUBindGroup] {
  // The host creates fresh views every frame; its texture objects change only with `version`.
  const key = [camera, cap.version];
  const c = self.spawnCache;
  if (c && c.key.every((k, i) => k === key[i])) return c.groups;
  const make = (next: GPUBuffer) =>
    self.device.createBindGroup({
      layout: self.layouts.spawn,
      entries: [
        ...probeEntriesLaneGpu(self),
        { binding: B.cam, resource: { buffer: camera } },
        { binding: B.lane, resource: { buffer: self.laneBuf } },
        { binding: B.particles, resource: { buffer: self.particles } },
        { binding: B.counters, resource: { buffer: self.counters } },
        { binding: B.dead, resource: { buffer: self.dead } },
        { binding: B.aliveNext, resource: { buffer: next } },
        { binding: B.depth, resource: cap.depth },
        { binding: B.confidence, resource: cap.confidence },
        { binding: B.mask, resource: cap.mask },
        { binding: B.rgb, resource: cap.rgb },
        { binding: B.sampler, resource: self.sampler },
      ],
    });
  // spawn writes into "next" = the list that is not current
  const groups: [GPUBindGroup, GPUBindGroup] = [make(self.alive[1]), make(self.alive[0])];
  self.spawnCache = { key, groups };
  return groups;
}

/**
 * The capture textures the spawn kernel binds: the host's, or (G2c) for a position source that
 * reads none (`noCapture`, FreeSpawn) 1x1 stand-ins, so the lane spawns without a live capture.
 * null = no spawn this frame.
 */
function spawnCaptureLaneGpu(self: LaneGpu, cap: CaptureTextures | null): CaptureTextures | null {
  if (cap) return cap;
  if (!positionSource(self.effect).block.noCapture) return null;
  if (!self.noCapture) {
    const tex = (format: GPUTextureFormat) =>
      self.device.createTexture({
        label: `vfx:${self.effect.def.id} no-capture ${format}`,
        size: [1, 1],
        format,
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
    const textures = [tex('r32float'), tex('r8unorm'), tex('r8unorm'), tex('rgba8unorm')];
    const [depth, confidence, mask, rgb] = textures.map((t) => t.createView());
    self.noCapture = {
      textures,
      views: {
        depth: depth!,
        confidence: confidence!,
        mask: mask!,
        rgb: rgb!,
        hasRgb: false,
        hasDepth: false,
        frameId: null,
        version: -1,
      },
    };
  }
  return self.noCapture.views;
}

/** Zeroed stand-in when a shared buffer is not provided (the blocks then do nothing). */
function fallbackLaneGpu(self: LaneGpu, slot: SharedSlot): GPUBuffer {
  const u = slot.use;
  let b = self.fallbacks.get(u.name);
  if (!b) {
    const size = Math.max(16, u.elementBytes * Math.max(1, u.minElements ?? 1));
    b = self.device.createBuffer({
      label: `vfx:${self.effect.def.id} fallback ${u.name}`,
      size: Math.ceil(size / 16) * 16,
      usage: u.kind === 'uniform' ? GPUBufferUsage.UNIFORM : GPUBufferUsage.STORAGE,
    });
    self.fallbacks.set(u.name, b);
  }
  return b;
}

/** The kernel's group-1 bind group; rebuilt when a shared buffer or the Trails event buffer changes. */
function extBindLaneGpu(self: LaneGpu, k: ExtKernel): GPUBindGroup {
  const trail = (self.trails ? kernelResourcesTrailsGpu(self.trails, k.name) : undefined) ?? [];
  const bufs = k.slots.map((s) => self.sharedUses.get(s.use.name)?.get()?.buffer ?? null);
  const key = [
    ...trail.map((t) => t.buffer),
    ...bufs.map((b, i) => b ?? fallbackLaneGpu(self, k.slots[i]!)),
  ];
  if (k.cache && k.cache.key.every((b, i) => b === key[i])) return k.cache.group;
  const group = self.device.createBindGroup({
    layout: k.layout,
    entries: [
      ...trail.map((t) => ({ binding: t.binding, resource: { buffer: t.buffer } })),
      ...k.slots.map((s, i) => ({
        binding: s.binding,
        resource: { buffer: key[trail.length + i]! },
      })),
    ],
  });
  k.cache = { key, group };
  return group;
}

/**
 * CPU part of the compute node for a frame: per-step uniforms into the staging slots (queue
 * writes). Returns the steps that run.
 */
function stageStepsLaneGpu(self: LaneGpu, f: LaneSimInput, n: number): number[] {
  const ran: number[] = [];
  const cap = spawnCaptureLaneGpu(self, f.capture);
  // The host always binds valid confidence (1x1 of 2 when absent) and mask (1x1 of 0) textures.
  const flags = f.capture ? LANE_FLAG.hasDepth | LANE_FLAG.hasConfidence | LANE_FLAG.hasMask : 0;
  for (let i = 0; i < n; i++) {
    const s = f.steps[i]!;
    if (!s.run) continue;
    ran.push(i);
    const reset = self.resetPending ? LANE_FLAG.reset : 0;
    self.resetPending = false;
    writeLaneUniform(self.laneData, {
      time: s.time,
      dt: f.fixedDt,
      throttle: f.throttle,
      capacity: self.cap,
      spawnRequest: cap ? s.spawnRequest : 0,
      frame: self.frame++,
      vertsPerParticle: self.shaders.output.vertsPerParticle,
      flags: flags | reset,
      params: self.effect.paramValues,
    });
    self.device.queue.writeBuffer(self.laneStage, i * LANE_UNIFORM_BYTES, self.laneData);
  }
  return ran;
}

function renderPipelineLaneGpu(self: LaneGpu, t: FrameTargets): GPURenderPipeline {
  const key = formatKey(t);
  if (self.renderP?.key === key) return self.renderP.pipeline;
  const module = self.device.createShaderModule({
    label: `vfx:${self.effect.def.id} render`,
    code: self.shaders.render,
  });
  const pipeline = self.device.createRenderPipeline(renderDescLaneGpu(self, t, module));
  self.renderP = { key, pipeline };
  return pipeline;
}

function renderDescLaneGpu(
  self: LaneGpu,
  t: Pick<FrameTargets, 'colorFormat' | 'depthFormat'>,
  module: GPUShaderModule,
): GPURenderPipelineDescriptor {
  const o = self.shaders.output;
  const blend: GPUBlendState =
    o.blend === 'additive'
      ? {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
        }
      : {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        };
  return {
    label: `vfx:${self.effect.def.id} render`,
    layout: self.device.createPipelineLayout({ bindGroupLayouts: [self.layouts.render] }),
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: t.colorFormat, blend }] },
    primitive: { topology: o.kind === 'point' ? 'point-list' : 'triangle-list' },
    depthStencil: {
      format: t.depthFormat,
      // Additive particles test against min(CG, real) but never write depth; alpha ones do.
      depthWriteEnabled: o.blend === 'alpha',
      depthCompare: 'less',
    },
  };
}

/** T414: does this lane draw into the G-buffer (opaque queue) on a deferred host? */
export function litLaneGpu(self: LaneGpu): boolean {
  return self.shaders.renderLit !== null;
}

function renderLitPipelineLaneGpu(self: LaneGpu, t: FrameTargets): GPURenderPipeline {
  const key = formatKey(t);
  if (self.renderLitP?.key === key) return self.renderLitP.pipeline;
  const module = self.device.createShaderModule({
    label: `vfx:${self.effect.def.id} render lit`,
    code: self.shaders.renderLit!,
  });
  const pipeline = self.device.createRenderPipeline(renderLitDescLaneGpu(self, t, module));
  self.renderLitP = { key, pipeline };
  return pipeline;
}

function renderLitDescLaneGpu(
  self: LaneGpu,
  t: LaneTargetFormats,
  module: GPUShaderModule,
): GPURenderPipelineDescriptor {
  return {
    label: `vfx:${self.effect.def.id} render lit`,
    layout: self.device.createPipelineLayout({ bindGroupLayouts: [self.layouts.render] }),
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: gbufferColorTargets(t.colorFormat) },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: t.depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
  };
}

/**
 * T414 draw hook for the `opaque` queue of a deferred host: an opaque output (OutputMesh) draws
 * into the G-buffer (`targets.gbuffer`), lit by the host's deferred lighting. Pure draw, like
 * `drawTransparentLaneGpu`; a lane without a lit variant or a host without a G-buffer draws
 * nothing here.
 */
export function drawOpaqueLaneGpu(
  self: LaneGpu,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  camera: GPUBuffer,
): void {
  if (self.dead_ || !self.simulated || !self.running) return;
  if (!litLaneGpu(self) || !targets.gbuffer) return;
  const rp = beginGBufferPass(encoder, targets, `vfx:${self.effect.def.id} output lit`);
  rp.setPipeline(renderLitPipelineLaneGpu(self, targets));
  rp.setBindGroup(0, renderBindsLaneGpu(self, camera)[self.cur]);
  rp.drawIndirect(self.args, ARGS.draw);
  rp.end();
}

function renderShadowPipelineLaneGpu(self: LaneGpu, format: GPUTextureFormat): GPURenderPipeline {
  if (self.renderShadowP?.key === format) return self.renderShadowP.pipeline;
  const module = self.device.createShaderModule({
    label: `vfx:${self.effect.def.id} shadow`,
    code: self.shaders.renderLit!,
  });
  const pipeline = self.device.createRenderPipeline(renderShadowDescLaneGpu(self, format, module));
  self.renderShadowP = { key: format, pipeline };
  return pipeline;
}

function renderShadowDescLaneGpu(
  self: LaneGpu,
  format: GPUTextureFormat,
  module: GPUShaderModule,
): GPURenderPipelineDescriptor {
  return {
    label: `vfx:${self.effect.def.id} shadow`,
    layout: self.device.createPipelineLayout({ bindGroupLayouts: [self.layouts.render] }),
    vertex: { module, entryPoint: 'vs' },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format, depthWriteEnabled: true, depthCompare: 'less' },
  };
}

/**
 * T415 draw hook for the shadow map: a lit (opaque) output draws its vertex stage depth-only
 * with the LIGHT's camera buffer (`camera`), so lit voxels cast shadows. Pure draw; lanes
 * without a lit variant draw nothing.
 */
export function drawShadowLaneGpu(
  self: LaneGpu,
  encoder: GPUCommandEncoder,
  targets: ShadowTargets,
  camera: GPUBuffer,
): void {
  if (self.dead_ || !self.simulated || !self.running) return;
  if (!litLaneGpu(self)) return;
  const rp = beginShadowPass(encoder, targets, `vfx:${self.effect.def.id} shadow`);
  rp.setPipeline(renderShadowPipelineLaneGpu(self, targets.depthFormat));
  rp.setBindGroup(0, renderBindsLaneGpu(self, camera)[self.cur]);
  rp.drawIndirect(self.args, ARGS.draw);
  rp.end();
}

/** T415: is this lane drawing lit (opaque) output now (a shadow caster with unknown bounds)? */
export function castsShadowLaneGpu(self: LaneGpu): boolean {
  return !self.dead_ && self.simulated && self.running && litLaneGpu(self);
}

/**
 * The lane's compute node (once per frame, not per view): one compute pass per fixed step due,
 * each with its own uniforms (staged copies), ping-ponging the alive lists. Zero steps records
 * nothing. The draw hook then shows the state after the last step.
 */
export function simulateLaneGpu(self: LaneGpu, encoder: GPUCommandEncoder, f: LaneSimInput): void {
  if (self.dead_) return;
  const n = Math.min(f.steps.length, MAX_SIM_STEPS);
  if (n === 0) return;
  self.running = f.steps[n - 1]!.run;
  const ran = stageStepsLaneGpu(self, f, n);
  if (ran.length === 0) return;
  self.drawThrottle = f.throttle;
  self.drawTime = f.steps[ran[ran.length - 1]!]!.time;
  self.drawDt = f.fixedDt;
  const t = self.now();
  self.ranAt = t;
  if (t - self.lastReadback >= READBACK_MS) {
    self.lastReadback = t;
    self.readbackDue = true;
  }
  const b = computeBindsLaneGpu(self, f.camera);
  const tr = self.trails;
  ran.forEach((i, k) => {
    const cur = self.cur;
    const next = 1 - cur;
    encoder.copyBufferToBuffer(
      self.laneStage,
      i * LANE_UNIFORM_BYTES,
      self.laneBuf,
      0,
      LANE_UNIFORM_BYTES,
    );
    const pass = encoder.beginComputePass({
      label: `vfx:${self.effect.def.id}`,
      // one timestamp pair spans the first .. last step of the frame
      timestampWrites: passWritesLaneTimer(self.timer, k === 0, k === ran.length - 1),
    });
    pass.setPipeline(self.prepareP);
    pass.setBindGroup(0, self.fixedBind);
    pass.dispatchWorkgroups(1);
    if (tr) beginFrameTrailsGpu(tr, pass); // swap event buffers, consumer args from last step's count
    pass.setPipeline(self.postP);
    pass.setBindGroup(0, b.post[cur]);
    if (self.extK.post) pass.setBindGroup(EXT_GROUP, extBindLaneGpu(self, self.extK.post));
    pass.dispatchWorkgroupsIndirect(self.args, ARGS.update);
    if (tr) consumeTrailsGpu(tr, pass); // last step's GPU events -> strip rings
    const spawnCap = spawnCaptureLaneGpu(self, f.capture);
    if (spawnCap) {
      pass.setPipeline(self.spawnP);
      pass.setBindGroup(0, spawnBindsLaneGpu(self, f.camera, spawnCap)[cur]);
      if (self.extK.spawn) pass.setBindGroup(EXT_GROUP, extBindLaneGpu(self, self.extK.spawn));
      pass.dispatchWorkgroupsIndirect(self.args, ARGS.spawn);
    }
    if (tr) sweepTrailsGpu(tr, pass); // finished strips back to the free stack
    pass.setPipeline(self.finalizeP);
    pass.setBindGroup(0, self.fixedBind);
    pass.dispatchWorkgroups(1);
    pass.end();
    self.cur = next;
  });
  self.simulated = true;
  afterPassLaneTimer(self.timer, encoder, self.readbackDue);
  if (self.readbackDue && !self.mapping) {
    encoder.copyBufferToBuffer(self.counters, 0, self.countersRead, 0, COUNTERS_BYTES);
    const p = self.probe;
    if (p) {
      encoder.copyBufferToBuffer(p.buffer, 0, self.countersRead, COUNTERS_BYTES, p.bytes);
      self.probeCopies++;
    }
    if (tr) copyStatsTrailsGpu(tr, encoder);
  } else self.readbackDue = false;
}

/** The lane draws `freeDrawCount(capacity, Throttle)` of its particles (nothing else reads it). */
const throttleIsDrawCount = (self: LaneGpu): boolean =>
  self.effect.render.block.id === 'OutputFreePoint';

/**
 * A frame without a step (time stopped, or a display faster than the step rate): no staged uniform
 * reaches `laneBuf`, so what the draws need is written here: the whole uniform of a lane that
 * swapped in on this frame (its buffer is new, all zero), and a Throttle that is the drawn count
 * when it moved. A lane that fell asleep draws its last state again when that Throttle rises; one
 * that never ran a step has none.
 */
export function holdLaneGpu(self: LaneGpu, throttle: number): void {
  if (self.dead_ || !self.simulated) return;
  const drawCount = throttleIsDrawCount(self);
  if (drawCount && throttle > SLEEP_THRESHOLD) self.running = true;
  if (drawCount) {
    if (Object.is(self.drawThrottle, throttle)) return;
  } else if (!self.running || !Number.isNaN(self.drawThrottle)) return;
  self.drawThrottle = throttle;
  writeLaneUniform(self.laneData, {
    time: self.drawTime,
    dt: self.drawDt,
    throttle,
    capacity: self.cap,
    spawnRequest: 0,
    frame: Math.max(0, self.frame - 1), // the last step's
    vertsPerParticle: self.shaders.output.vertsPerParticle,
    flags: 0,
    params: self.effect.paramValues,
  });
  self.device.queue.writeBuffer(self.laneBuf, 0, self.laneData);
}

/**
 * Draw hook for the `transparent` queue: draws the state the last `simulate` left, depth-tested
 * against min(CG, real), with THIS view's camera buffer. Pure draw: no simulation state moves,
 * so any number of views may call it per frame (T406).
 */
export function drawTransparentLaneGpu(
  self: LaneGpu,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  camera: GPUBuffer,
): void {
  if (self.dead_ || !self.simulated || !self.running) return;
  // Throttle leaves no particle: no 6 x capacity vertices that are all outside the clip volume
  if (throttleIsDrawCount(self) && freeDrawCount(self.cap, self.drawThrottle) === 0) return;
  if (self.trails) {
    encodeDrawTrailsGpu(self.trails, encoder, targets, camera);
    return;
  }
  const rp = beginLoadPass(encoder, targets, `vfx:${self.effect.def.id} output`);
  rp.setPipeline(renderPipelineLaneGpu(self, targets));
  rp.setBindGroup(0, renderBindsLaneGpu(self, camera)[self.cur]);
  rp.drawIndirect(self.args, ARGS.draw);
  rp.end();
}

export function afterSubmitLaneGpu(self: LaneGpu): void {
  afterSubmitLaneTimer(self.timer);
  if (self.trails) afterSubmitTrailsGpu(self.trails);
  if (!self.readbackDue) return;
  self.readbackDue = false;
  self.mapping = true;
  const read = self.countersRead;
  const probe = self.probe;
  const stride = probe?.stride;
  const frame = self.frame - 1; // the last step before the copy
  read.mapAsync(GPUMapMode.READ).then(
    () => {
      if (self.dead_) return;
      const data = read.getMappedRange().slice(0);
      const c = new Uint32Array(data, 0, COUNTERS_BYTES / 4);
      read.unmap();
      // not a copy of the slots the rows were on before
      if (probe && probe.stride === stride)
        probe.read = { frame, bytes: data.slice(COUNTERS_BYTES) };
      self.stats.alive = c[COUNTER.alive] ?? null;
      self.stats.spawned = c[COUNTER.spawned] ?? null;
      self.stats.requested = c[COUNTER.requested] ?? null;
      self.stats.reseeded = c[COUNTER.reseeded] ?? null;
      self.mapping = false;
    },
    () => {
      self.mapping = false;
    },
  );
}

/**
 * Dev / verification: mean position and velocity over the alive particles (one full copy of
 * the pool; not for the frame loop).
 */
export async function sampleMotionLaneGpu(
  self: LaneGpu,
): Promise<{ alive: number; meanVelocity: number[]; meanSpeed: number }> {
  const d = self.device;
  const size = self.cap * VFX_PARTICLE_BYTES;
  const rp = d.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const ra = d.createBuffer({
    size: self.cap * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const rc = d.createBuffer({
    size: COUNTERS_BYTES,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const enc = d.createCommandEncoder();
  enc.copyBufferToBuffer(self.particles, 0, rp, 0, size);
  enc.copyBufferToBuffer(self.alive[self.cur === 0 ? 0 : 1], 0, ra, 0, self.cap * 4);
  enc.copyBufferToBuffer(self.counters, 0, rc, 0, COUNTERS_BYTES);
  d.queue.submit([enc.finish()]);
  await Promise.all([
    rp.mapAsync(GPUMapMode.READ),
    ra.mapAsync(GPUMapMode.READ),
    rc.mapAsync(GPUMapMode.READ),
  ]);
  const p = new Float32Array(rp.getMappedRange());
  const a = new Uint32Array(ra.getMappedRange());
  const n = Math.min(self.cap, new Uint32Array(rc.getMappedRange())[COUNTER.alive] ?? 0);
  const v = [0, 0, 0];
  let speed = 0;
  for (let i = 0; i < n; i++) {
    const o = (a[i] ?? 0) * (VFX_PARTICLE_BYTES / 4) + 4;
    const vx = p[o] ?? 0;
    const vy = p[o + 1] ?? 0;
    const vz = p[o + 2] ?? 0;
    v[0]! += vx;
    v[1]! += vy;
    v[2]! += vz;
    speed += Math.hypot(vx, vy, vz);
  }
  rp.destroy();
  ra.destroy();
  rc.destroy();
  const k = n > 0 ? 1 / n : 0;
  return { alive: n, meanVelocity: v.map((x) => x * k), meanSpeed: speed * k };
}

/**
 * Dev / verification (T311 e2e): up to `max` alive particles (evenly strided over the alive
 * list) as plain fields, plus the alive count. One full pool copy; not for the frame loop.
 */
export async function sampleParticlesLaneGpu(
  self: LaneGpu,
  max: number,
): Promise<{
  alive: number;
  particles: {
    position: [number, number, number];
    velocity: [number, number, number];
    age: number;
    lifetime: number;
    seed: number;
  }[];
}> {
  const d = self.device;
  const size = self.cap * VFX_PARTICLE_BYTES;
  const rp = d.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const ra = d.createBuffer({
    size: self.cap * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const rc = d.createBuffer({
    size: COUNTERS_BYTES,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const enc = d.createCommandEncoder();
  enc.copyBufferToBuffer(self.particles, 0, rp, 0, size);
  enc.copyBufferToBuffer(self.alive[self.cur === 0 ? 0 : 1], 0, ra, 0, self.cap * 4);
  enc.copyBufferToBuffer(self.counters, 0, rc, 0, COUNTERS_BYTES);
  d.queue.submit([enc.finish()]);
  await Promise.all([
    rp.mapAsync(GPUMapMode.READ),
    ra.mapAsync(GPUMapMode.READ),
    rc.mapAsync(GPUMapMode.READ),
  ]);
  const p = new Float32Array(rp.getMappedRange());
  const a = new Uint32Array(ra.getMappedRange());
  const n = Math.min(self.cap, new Uint32Array(rc.getMappedRange())[COUNTER.alive] ?? 0);
  const step = Math.max(1, Math.ceil(n / Math.max(1, max)));
  const particles = [];
  for (let i = 0; i < n; i += step) {
    const o = (a[i] ?? 0) * (VFX_PARTICLE_BYTES / 4);
    particles.push({
      position: [p[o] ?? 0, p[o + 1] ?? 0, p[o + 2] ?? 0] as [number, number, number],
      age: p[o + 3] ?? 0,
      velocity: [p[o + 4] ?? 0, p[o + 5] ?? 0, p[o + 6] ?? 0] as [number, number, number],
      lifetime: p[o + 7] ?? 0,
      seed: p[o + 13] ?? 0,
    });
  }
  rp.destroy();
  ra.destroy();
  rc.destroy();
  return { alive: n, particles };
}

/** The pool buffers go with the last lane holding them (`poolRef`, shared by adoption). */
export function disposeLaneGpu(self: LaneGpu): void {
  if (self.dead_) return;
  self.dead_ = true;
  self.adoptedFrom = null;
  const pool =
    --self.poolRef.n > 0
      ? []
      : [self.particles, self.counters, self.args, self.dead, ...self.alive];
  for (const b of [
    ...pool,
    self.countersRead,
    ...(self.probe ? [self.probe.buffer] : []),
    self.laneBuf,
    self.laneStage,
    self.modelBuf,
    ...self.fallbacks.values(),
    ...(self.noCapture?.textures ?? []),
  ])
    b.destroy();
  if (self.trails) disposeTrailsGpu(self.trails);
  disposeLaneTimer(self.timer);
}
