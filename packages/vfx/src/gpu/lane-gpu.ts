/**
 * GPU side of one VFX lane: buffers, explicit bind group layouts, the fixed / generated WGSL
 * kernels, the user `update` pipeline (hot-swapped by revision), the output pipeline, and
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
  type PipelineApplyResult as ApplyResult,
  type SharedUse,
  createRevisionSlot,
  supersedeRevision,
  acceptRevision,
  isLatestRevision,
  stageRevision,
  swapRevisionSlot,
  revisionSlotCurrent,
} from '@render-riff/gpu-pass';
import { B, generateLaneShaders, EXT_GROUP, type LaneShaders, type SharedSlot } from '../codegen';
import {
  ARGS,
  ARGS_BYTES,
  COUNTER,
  COUNTERS_BYTES,
  LANE_FLAG,
  LANE_UNIFORM_BYTES,
  VFX_PARTICLE_BYTES,
  VFX_UPDATE_LAYOUT,
  writeLaneUniform,
  writeUpdateParams,
} from '../layout';
import type { ResolvedEffect } from '../schema';
import { LaneTimer, type TimingSource, createLaneTimer, passWritesLaneTimer, afterPassLaneTimer, afterSubmitLaneTimer, disposeLaneTimer } from './timing';
import { TrailsGpu, type TrailsStats } from './trails-gpu';

const READBACK_MS = 250; // 4 Hz

export interface LaneGpuStats {
  alive: number | null;
  spawned: number | null;
  requested: number | null;
  ms: number | null;
  timing: TimingSource;
  updateRevision: number | null;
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
  midi: ArrayLike<number> | null;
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

type Waiter = (status: 'applied' | 'stale' | 'disposed', firstFrameAt: number | null) => void;

// GPUShaderStage flag values (spec constants), local so the module also loads in Node tests.
const C = 0x4; // COMPUTE
const V = 0x1; // VERTEX

export class LaneGpu {
  readonly shaders: LaneShaders;
  private readonly cap: number;
  private readonly particles: GPUBuffer;
  private readonly counters: GPUBuffer;
  private readonly countersRead: GPUBuffer;
  private readonly args: GPUBuffer;
  private readonly dead: GPUBuffer;
  private readonly alive: [GPUBuffer, GPUBuffer];
  private readonly laneBuf: GPUBuffer;
  private readonly updBuf: GPUBuffer;
  /**
   * Per-step uniform staging: one slot per fixed step, copied into `laneBuf` / `updBuf` inside the
   * encoder right before that step's compute pass (queue.writeBuffer would land before ALL steps).
   */
  private readonly laneStage: GPUBuffer;
  private readonly updStage: GPUBuffer;
  private readonly laneData = new ArrayBuffer(LANE_UNIFORM_BYTES);
  private readonly updData = new Float32Array(VFX_UPDATE_LAYOUT.params.size / 4);
  private readonly timer: LaneTimer;
  private readonly trails: TrailsGpu | null;
  private readonly sampler: GPUSampler;
  private readonly layouts: {
    fixed: GPUBindGroupLayout;
    post: GPUBindGroupLayout;
    spawn: GPUBindGroupLayout;
    update: GPUBindGroupLayout;
    render: GPUBindGroupLayout;
  };
  private readonly prepareP: GPUComputePipeline;
  private readonly finalizeP: GPUComputePipeline;
  private readonly postP: GPUComputePipeline;
  private readonly spawnP: GPUComputePipeline;
  private renderP: { key: string; pipeline: GPURenderPipeline } | null = null;
  private readonly updateSlot = createRevisionSlot<GPUComputePipeline>();
  private readonly waiters = new Map<number, Waiter>();
  private swappedRevision: number | null = null;
  private fixedBind: GPUBindGroup;
  private computeCache: {
    camera: GPUBuffer;
    post: [GPUBindGroup, GPUBindGroup];
    update: [GPUBindGroup, GPUBindGroup];
  } | null = null;
  /** render[i] draws alive list i; one entry per view camera buffer. */
  private readonly renderCache = new Map<GPUBuffer, [GPUBindGroup, GPUBindGroup]>();
  private spawnCache: { key: unknown[]; groups: [GPUBindGroup, GPUBindGroup] } | null = null;
  /** Group 1 (EXT_GROUP: Trails + shared buffers) per kernel that binds any; null = none. */
  private readonly extK: {
    post: ExtKernel | null;
    spawn: ExtKernel | null;
  };
  private readonly fallbacks = new Map<string, GPUBuffer>();
  /** Index of the alive list the last finalize published (the one drawn). */
  private cur = 0;
  private frame = 0;
  /** The lane's last simulated step ran (awake): it draws. */
  private running = false;
  /** At least one step was recorded: the alive list / args hold a drawable state. */
  private simulated = false;
  private lastReadback = -Infinity;
  private readbackDue = false;
  private mapping = false;
  private dead_ = false;
  private readonly capacityError: string | null;
  private stats: LaneGpuStats;

  constructor(
    private readonly device: GPUDevice,
    readonly effect: ResolvedEffect,
    private readonly now: () => number = () => performance.now(),
    /** Registered shared-buffer uses by resource name (VfxLayer registers them, T308). */
    private readonly sharedUses: ReadonlyMap<string, SharedUse> = new Map(),
  ) {
    const label = `vfx:${effect.def.id}`;
    const wanted = effect.def.capacity;
    const maxCap = maxLaneCapacity(device);
    this.cap = Math.min(wanted, maxCap);
    this.capacityError =
      this.cap < wanted
        ? `lane ${effect.def.id}: capacity ${wanted} needs ${wanted * VFX_PARTICLE_BYTES} B but the device allows ${maxCap * VFX_PARTICLE_BYTES} B per storage binding; clamped to ${this.cap}`
        : null;
    if (this.capacityError) console.warn(`[vfx] ${this.capacityError}`);
    this.shaders = generateLaneShaders(effect);
    const buf = (name: string, size: number, usage: number) =>
      device.createBuffer({ label: `${label} ${name}`, size, usage });
    const S = GPUBufferUsage.STORAGE;
    const D = GPUBufferUsage.COPY_DST;
    this.particles = buf(
      'particles',
      this.cap * VFX_PARTICLE_BYTES,
      S | D | GPUBufferUsage.COPY_SRC,
    );
    this.counters = buf('counters', COUNTERS_BYTES, S | D | GPUBufferUsage.COPY_SRC);
    this.countersRead = buf('counters read', COUNTERS_BYTES, GPUBufferUsage.MAP_READ | D);
    this.args = buf('args', ARGS_BYTES, S | D | GPUBufferUsage.INDIRECT);
    this.dead = buf('dead', this.cap * 4, S | D);
    this.alive = [
      buf('alive A', this.cap * 4, S | D | GPUBufferUsage.COPY_SRC),
      buf('alive B', this.cap * 4, S | D | GPUBufferUsage.COPY_SRC),
    ];
    this.laneBuf = buf('lane', LANE_UNIFORM_BYTES, GPUBufferUsage.UNIFORM | D);
    this.updBuf = buf('update params', VFX_UPDATE_LAYOUT.params.size, GPUBufferUsage.UNIFORM | D);
    this.laneStage = buf(
      'lane stage',
      LANE_UNIFORM_BYTES * MAX_SIM_STEPS,
      GPUBufferUsage.COPY_SRC | D,
    );
    this.updStage = buf(
      'update params stage',
      VFX_UPDATE_LAYOUT.params.size * MAX_SIM_STEPS,
      GPUBufferUsage.COPY_SRC | D,
    );
    this.timer = createLaneTimer(device, label);
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.stats = {
      alive: 0,
      spawned: 0,
      requested: 0,
      ms: null,
      timing: this.timer.source,
      updateRevision: null,
      trails: null,
      error: this.capacityError,
    };

    // Initial pool: every slot dead; deadList[i] = cap - 1 - i (pool-sim.ts mirrors this).
    const deadInit = new Uint32Array(this.cap);
    for (let i = 0; i < this.cap; i++) deadInit[i] = this.cap - 1 - i;
    device.queue.writeBuffer(this.dead, 0, deadInit);
    const counters = new Uint32Array(COUNTERS_BYTES / 4);
    counters[COUNTER.dead] = this.cap;
    device.queue.writeBuffer(this.counters, 0, counters);
    device.queue.writeBuffer(this.args, 0, new Uint32Array(ARGS_BYTES / 4));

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
    const poolEntries = [
      uni(B.cam, C),
      uni(B.lane, C),
      sto(B.particles),
      sto(B.counters),
      sto(B.dead),
      sto(B.aliveNext),
    ];
    this.layouts = {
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
      update: bgl('update', [
        sto(VFX_UPDATE_LAYOUT.particlesBinding),
        sto(VFX_UPDATE_LAYOUT.aliveBinding),
        sto(VFX_UPDATE_LAYOUT.countersBinding),
        uni(VFX_UPDATE_LAYOUT.paramsBinding, C),
      ]),
      render: bgl('render', [
        uni(B.cam, V),
        uni(B.lane, V),
        sto(B.particles, true, V),
        sto(B.aliveCur, true, V),
      ]),
    };
    this.trails = this.shaders.trails
      ? new TrailsGpu(device, label, this.shaders.trails, this.laneBuf, this.args)
      : null;
    // Extension group 1 per kernel (EXT_GROUP in codegen.ts): Trails bindings + shared buffers.
    const extKernel = (name: 'post' | 'spawn'): ExtKernel | null => {
      const slots = this.shaders.shared[name];
      const trail = this.trails?.kernelLayoutEntries(name) ?? [];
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
    this.extK = { post: extKernel('post'), spawn: extKernel('spawn') };
    const compute = (
      name: string,
      code: string,
      layout: GPUBindGroupLayout,
      ext: ExtKernel | null = null,
    ) =>
      device.createComputePipeline({
        label: `${label} ${name}`,
        layout: device.createPipelineLayout({
          bindGroupLayouts: ext ? [layout, ext.layout] : [layout],
        }),
        compute: {
          module: device.createShaderModule({ label: `${label} ${name}`, code }),
          entryPoint: 'main',
        },
      });
    this.prepareP = compute('prepare', this.shaders.prepare, this.layouts.fixed);
    this.finalizeP = compute('finalize', this.shaders.finalize, this.layouts.fixed);
    this.postP = compute('post', this.shaders.post, this.layouts.post, this.extK.post);
    this.spawnP = compute('spawn', this.shaders.spawn, this.layouts.spawn, this.extK.spawn);
    this.fixedBind = device.createBindGroup({
      layout: this.layouts.fixed,
      entries: [
        { binding: B.lane, resource: { buffer: this.laneBuf } },
        { binding: B.counters, resource: { buffer: this.counters } },
        { binding: B.args, resource: { buffer: this.args } },
      ],
    });
  }

  getStats(): LaneGpuStats {
    return {
      ...this.stats,
      ms: this.timer.ms,
      updateRevision: this.swappedRevision,
      trails: this.trails?.getStats() ?? null,
      error: this.capacityError,
    };
  }

  get capacity(): number {
    return this.cap;
  }

  // --- update pipeline (live GLSL edit) --------------------------------------

  /** Engine-compatible: a newer revision was issued upstream (apply-controller). */
  supersede(revision: number): void {
    const { superseded, dropped } = supersedeRevision(this.updateSlot, revision);
    if (superseded && dropped?.revision != null) this.resolve(dropped.revision, 'stale', null);
  }

  /** Build the compiled `update` WGSL and swap it in at the next encoded frame. */
  async applyUpdate(wgsl: string, revision: number): Promise<ApplyResult> {
    const base = (
      status: ApplyResult['status'],
      extra: Partial<ApplyResult> = {},
    ): ApplyResult => ({
      kind: 'compute',
      revision,
      status,
      messages: [],
      pipelineError: null,
      timings: { moduleMs: 0, compilationInfoMs: 0, pipelineMs: 0, firstFrameAt: null },
      deviceLost: null,
      ...extra,
    });
    if (this.dead_) return base('disposed');
    const { accepted, dropped } = acceptRevision(this.updateSlot, revision);
    if (!accepted) return base('stale');
    if (dropped?.revision != null) this.resolve(dropped.revision, 'stale', null);
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layouts.update] });
    const built = await buildPipeline(
      this.device,
      wgsl,
      (module) =>
        this.device.createComputePipelineAsync({
          label: `vfx:${this.effect.def.id} update r${revision}`,
          layout,
          compute: { module, entryPoint: 'main' },
        }),
      this.now,
    );
    const fields = {
      messages: built.messages,
      pipelineError: built.ok ? null : built.pipelineError,
      timings: { ...built.timings, firstFrameAt: null },
    };
    if (this.dead_) return base('disposed', fields);
    if (!isLatestRevision(this.updateSlot, revision)) return base('stale', fields);
    if (!built.ok) return base('failed', fields);
    return new Promise<ApplyResult>((resolve) => {
      this.waiters.set(revision, (status, firstFrameAt) =>
        resolve(base(status, { ...fields, timings: { ...fields.timings, firstFrameAt } })),
      );
      stageRevision(this.updateSlot, revision, built.pipeline);
      if (!this.running) this.swapUpdate(); // sleeping lane: swap now, used on wake
    });
  }

  private resolve(rev: number, status: 'applied' | 'stale' | 'disposed', at: number | null) {
    const w = this.waiters.get(rev);
    if (!w) return;
    this.waiters.delete(rev);
    w(status, at);
  }

  private pendingApplied: number | null = null;

  private swapUpdate(): void {
    const e = swapRevisionSlot(this.updateSlot);
    if (e?.revision == null) return;
    this.swappedRevision = e.revision;
    if (this.running) this.pendingApplied = e.revision;
    else this.resolve(e.revision, 'applied', null);
  }

  // --- frame ------------------------------------------------------------------

  private computeBinds(camera: GPUBuffer) {
    if (this.computeCache?.camera === camera) return this.computeCache;
    const d = this.device;
    const pool = (next: GPUBuffer) => [
      { binding: B.cam, resource: { buffer: camera } },
      { binding: B.lane, resource: { buffer: this.laneBuf } },
      { binding: B.particles, resource: { buffer: this.particles } },
      { binding: B.counters, resource: { buffer: this.counters } },
      { binding: B.dead, resource: { buffer: this.dead } },
      { binding: B.aliveNext, resource: { buffer: next } },
    ];
    const pair = <T>(f: (cur: GPUBuffer, next: GPUBuffer) => T): [T, T] => [
      f(this.alive[0], this.alive[1]),
      f(this.alive[1], this.alive[0]),
    ];
    const L = VFX_UPDATE_LAYOUT;
    this.computeCache = {
      camera,
      post: pair((cur, next) =>
        d.createBindGroup({
          layout: this.layouts.post,
          entries: [...pool(next), { binding: B.aliveCur, resource: { buffer: cur } }],
        }),
      ),
      update: pair((cur) =>
        d.createBindGroup({
          layout: this.layouts.update,
          entries: [
            { binding: L.particlesBinding, resource: { buffer: this.particles } },
            { binding: L.aliveBinding, resource: { buffer: cur } },
            { binding: L.countersBinding, resource: { buffer: this.counters } },
            { binding: L.paramsBinding, resource: { buffer: this.updBuf } },
          ],
        }),
      ),
    };
    return this.computeCache;
  }

  /** Draw bind groups for one view's camera buffer (render[i] draws alive list i). */
  private renderBinds(camera: GPUBuffer): [GPUBindGroup, GPUBindGroup] {
    let r = this.renderCache.get(camera);
    if (!r) {
      const make = (cur: GPUBuffer) =>
        this.device.createBindGroup({
          layout: this.layouts.render,
          entries: [
            { binding: B.cam, resource: { buffer: camera } },
            { binding: B.lane, resource: { buffer: this.laneBuf } },
            { binding: B.particles, resource: { buffer: this.particles } },
            { binding: B.aliveCur, resource: { buffer: cur } },
          ],
        });
      r = [make(this.alive[0]), make(this.alive[1])];
      this.renderCache.set(camera, r);
    }
    return r;
  }

  private spawnBinds(camera: GPUBuffer, cap: CaptureTextures): [GPUBindGroup, GPUBindGroup] {
    // The host creates fresh views every frame; its texture objects change only with `version`.
    const key = [camera, cap.version];
    const c = this.spawnCache;
    if (c && c.key.every((k, i) => k === key[i])) return c.groups;
    const make = (next: GPUBuffer) =>
      this.device.createBindGroup({
        layout: this.layouts.spawn,
        entries: [
          { binding: B.cam, resource: { buffer: camera } },
          { binding: B.lane, resource: { buffer: this.laneBuf } },
          { binding: B.particles, resource: { buffer: this.particles } },
          { binding: B.counters, resource: { buffer: this.counters } },
          { binding: B.dead, resource: { buffer: this.dead } },
          { binding: B.aliveNext, resource: { buffer: next } },
          { binding: B.depth, resource: cap.depth },
          { binding: B.confidence, resource: cap.confidence },
          { binding: B.mask, resource: cap.mask },
          { binding: B.rgb, resource: cap.rgb },
          { binding: B.sampler, resource: this.sampler },
        ],
      });
    // spawn writes into "next" = the list that is not current
    const groups: [GPUBindGroup, GPUBindGroup] = [make(this.alive[1]), make(this.alive[0])];
    this.spawnCache = { key, groups };
    return groups;
  }

  /** Zeroed stand-in when a shared buffer is not provided (the blocks then do nothing). */
  private fallback(slot: SharedSlot): GPUBuffer {
    const u = slot.use;
    let b = this.fallbacks.get(u.name);
    if (!b) {
      const size = Math.max(16, u.elementBytes * Math.max(1, u.minElements ?? 1));
      b = this.device.createBuffer({
        label: `vfx:${this.effect.def.id} fallback ${u.name}`,
        size: Math.ceil(size / 16) * 16,
        usage: u.kind === 'uniform' ? GPUBufferUsage.UNIFORM : GPUBufferUsage.STORAGE,
      });
      this.fallbacks.set(u.name, b);
    }
    return b;
  }

  /** The kernel's group-1 bind group; rebuilt when a shared buffer or the Trails event buffer changes. */
  private extBind(k: ExtKernel): GPUBindGroup {
    const trail = this.trails?.kernelResources(k.name) ?? [];
    const bufs = k.slots.map((s) => this.sharedUses.get(s.use.name)?.get()?.buffer ?? null);
    const key = [
      ...trail.map((t) => t.buffer),
      ...bufs.map((b, i) => b ?? this.fallback(k.slots[i]!)),
    ];
    if (k.cache && k.cache.key.every((b, i) => b === key[i])) return k.cache.group;
    const group = this.device.createBindGroup({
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
   * writes) and the update swap. Returns the steps that run.
   */
  private stageSteps(f: LaneSimInput, n: number): number[] {
    const ran: number[] = [];
    const cap = f.capture;
    // The host always binds valid confidence (1x1 of 2 when absent) and mask (1x1 of 0) textures.
    const flags = cap ? LANE_FLAG.hasDepth | LANE_FLAG.hasConfidence | LANE_FLAG.hasMask : 0;
    for (let i = 0; i < n; i++) {
      const s = f.steps[i]!;
      if (!s.run) continue;
      ran.push(i);
      writeLaneUniform(this.laneData, {
        time: s.time,
        dt: f.fixedDt,
        throttle: f.throttle,
        capacity: this.cap,
        spawnRequest: cap ? s.spawnRequest : 0,
        frame: this.frame++,
        vertsPerParticle: this.shaders.output.vertsPerParticle,
        flags,
        params: this.effect.paramValues,
      });
      this.device.queue.writeBuffer(this.laneStage, i * LANE_UNIFORM_BYTES, this.laneData);
      writeUpdateParams(this.updData, {
        time: s.time,
        dt: f.fixedDt,
        throttle: f.throttle,
        laneSeed: 0,
        midi: f.midi ?? undefined,
      });
      this.device.queue.writeBuffer(this.updStage, i * VFX_UPDATE_LAYOUT.params.size, this.updData);
    }
    return ran;
  }

  private renderPipeline(t: FrameTargets): GPURenderPipeline {
    const key = `${t.colorFormat}/${t.depthFormat}`;
    if (this.renderP?.key === key) return this.renderP.pipeline;
    const o = this.shaders.output;
    const module = this.device.createShaderModule({
      label: `vfx:${this.effect.def.id} render`,
      code: this.shaders.render,
    });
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
    const pipeline = this.device.createRenderPipeline({
      label: `vfx:${this.effect.def.id} render`,
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layouts.render] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: t.colorFormat, blend }] },
      primitive: { topology: o.kind === 'point' ? 'point-list' : 'triangle-list' },
      depthStencil: {
        format: t.depthFormat,
        // Additive particles test against min(CG, real) but never write depth; alpha ones do.
        depthWriteEnabled: o.blend === 'alpha',
        depthCompare: 'less',
      },
    });
    this.renderP = { key, pipeline };
    return pipeline;
  }

  /**
   * The lane's compute node (once per frame, not per view): one compute pass per fixed step due,
   * each with its own uniforms (staged copies), ping-ponging the alive lists. Zero steps records
   * nothing. The draw hook then shows the state after the last step.
   */
  simulate(encoder: GPUCommandEncoder, f: LaneSimInput): void {
    if (this.dead_) return;
    const n = Math.min(f.steps.length, MAX_SIM_STEPS);
    if (n === 0) return;
    this.running = f.steps[n - 1]!.run;
    const ran = this.stageSteps(f, n);
    if (ran.length === 0) return;
    this.swapUpdate();
    const t = this.now();
    if (t - this.lastReadback >= READBACK_MS) {
      this.lastReadback = t;
      this.readbackDue = true;
    }
    const b = this.computeBinds(f.camera);
    const tr = this.trails;
    ran.forEach((i, k) => {
      const cur = this.cur;
      const next = 1 - cur;
      encoder.copyBufferToBuffer(
        this.laneStage,
        i * LANE_UNIFORM_BYTES,
        this.laneBuf,
        0,
        LANE_UNIFORM_BYTES,
      );
      const us = VFX_UPDATE_LAYOUT.params.size;
      encoder.copyBufferToBuffer(this.updStage, i * us, this.updBuf, 0, us);
      const pass = encoder.beginComputePass({
        label: `vfx:${this.effect.def.id}`,
        // one timestamp pair spans the first .. last step of the frame
        timestampWrites: passWritesLaneTimer(this.timer, k === 0, k === ran.length - 1),
      });
      pass.setPipeline(this.prepareP);
      pass.setBindGroup(0, this.fixedBind);
      pass.dispatchWorkgroups(1);
      tr?.beginFrame(pass); // swap event buffers, consumer args from last step's count
      const upd = revisionSlotCurrent(this.updateSlot)?.value;
      if (upd) {
        pass.setPipeline(upd);
        pass.setBindGroup(0, b.update[cur]);
        pass.dispatchWorkgroupsIndirect(this.args, ARGS.update);
      }
      pass.setPipeline(this.postP);
      pass.setBindGroup(0, b.post[cur]);
      if (this.extK.post) pass.setBindGroup(EXT_GROUP, this.extBind(this.extK.post));
      pass.dispatchWorkgroupsIndirect(this.args, ARGS.update);
      tr?.consume(pass); // last step's GPU events -> strip rings
      if (f.capture) {
        pass.setPipeline(this.spawnP);
        pass.setBindGroup(0, this.spawnBinds(f.camera, f.capture)[cur]);
        if (this.extK.spawn) pass.setBindGroup(EXT_GROUP, this.extBind(this.extK.spawn));
        pass.dispatchWorkgroupsIndirect(this.args, ARGS.spawn);
      }
      tr?.sweep(pass); // finished strips back to the free stack
      pass.setPipeline(this.finalizeP);
      pass.setBindGroup(0, this.fixedBind);
      pass.dispatchWorkgroups(1);
      pass.end();
      this.cur = next;
    });
    this.simulated = true;
    afterPassLaneTimer(this.timer, encoder, this.readbackDue);
    if (this.readbackDue && !this.mapping) {
      encoder.copyBufferToBuffer(this.counters, 0, this.countersRead, 0, COUNTERS_BYTES);
      tr?.copyStats(encoder);
    } else this.readbackDue = false;
  }

  /**
   * Draw hook for the `transparent` queue: draws the state the last `simulate` left, depth-tested
   * against min(CG, real), with THIS view's camera buffer. Pure draw: no simulation state moves,
   * so any number of views may call it per frame (T406).
   */
  drawTransparent(encoder: GPUCommandEncoder, targets: FrameTargets, camera: GPUBuffer): void {
    if (this.dead_ || !this.simulated || !this.running) return;
    if (this.trails) {
      this.trails.encodeDraw(encoder, targets, camera);
      return;
    }
    const rp = beginLoadPass(encoder, targets, `vfx:${this.effect.def.id} output`);
    rp.setPipeline(this.renderPipeline(targets));
    rp.setBindGroup(0, this.renderBinds(camera)[this.cur]);
    rp.drawIndirect(this.args, ARGS.draw);
    rp.end();
  }

  afterSubmit(): void {
    if (this.pendingApplied !== null) {
      this.resolve(this.pendingApplied, 'applied', this.now());
      this.pendingApplied = null;
    }
    afterSubmitLaneTimer(this.timer);
    this.trails?.afterSubmit();
    if (!this.readbackDue) return;
    this.readbackDue = false;
    this.mapping = true;
    const read = this.countersRead;
    read.mapAsync(GPUMapMode.READ).then(
      () => {
        if (this.dead_) return;
        const c = new Uint32Array(read.getMappedRange().slice(0));
        read.unmap();
        this.stats.alive = c[COUNTER.alive] ?? null;
        this.stats.spawned = c[COUNTER.spawned] ?? null;
        this.stats.requested = c[COUNTER.requested] ?? null;
        this.mapping = false;
      },
      () => {
        this.mapping = false;
      },
    );
  }

  /**
   * Dev / verification: mean position and velocity over the alive particles (one full copy of
   * the pool; not for the frame loop).
   */
  async sampleMotion(): Promise<{ alive: number; meanVelocity: number[]; meanSpeed: number }> {
    const d = this.device;
    const size = this.cap * VFX_PARTICLE_BYTES;
    const rp = d.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const ra = d.createBuffer({
      size: this.cap * 4,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const rc = d.createBuffer({
      size: COUNTERS_BYTES,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const enc = d.createCommandEncoder();
    enc.copyBufferToBuffer(this.particles, 0, rp, 0, size);
    enc.copyBufferToBuffer(this.alive[this.cur === 0 ? 0 : 1], 0, ra, 0, this.cap * 4);
    enc.copyBufferToBuffer(this.counters, 0, rc, 0, COUNTERS_BYTES);
    d.queue.submit([enc.finish()]);
    await Promise.all([
      rp.mapAsync(GPUMapMode.READ),
      ra.mapAsync(GPUMapMode.READ),
      rc.mapAsync(GPUMapMode.READ),
    ]);
    const p = new Float32Array(rp.getMappedRange());
    const a = new Uint32Array(ra.getMappedRange());
    const n = Math.min(this.cap, new Uint32Array(rc.getMappedRange())[COUNTER.alive] ?? 0);
    const v = [0, 0, 0];
    let speed = 0;
    for (let i = 0; i < n; i++) {
      const o = (a[i] ?? 0) * 16 + 4;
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
  async sampleParticles(max: number): Promise<{
    alive: number;
    particles: {
      position: [number, number, number];
      velocity: [number, number, number];
      age: number;
      lifetime: number;
      seed: number;
    }[];
  }> {
    const d = this.device;
    const size = this.cap * VFX_PARTICLE_BYTES;
    const rp = d.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const ra = d.createBuffer({
      size: this.cap * 4,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const rc = d.createBuffer({
      size: COUNTERS_BYTES,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const enc = d.createCommandEncoder();
    enc.copyBufferToBuffer(this.particles, 0, rp, 0, size);
    enc.copyBufferToBuffer(this.alive[this.cur === 0 ? 0 : 1], 0, ra, 0, this.cap * 4);
    enc.copyBufferToBuffer(this.counters, 0, rc, 0, COUNTERS_BYTES);
    d.queue.submit([enc.finish()]);
    await Promise.all([
      rp.mapAsync(GPUMapMode.READ),
      ra.mapAsync(GPUMapMode.READ),
      rc.mapAsync(GPUMapMode.READ),
    ]);
    const p = new Float32Array(rp.getMappedRange());
    const a = new Uint32Array(ra.getMappedRange());
    const n = Math.min(this.cap, new Uint32Array(rc.getMappedRange())[COUNTER.alive] ?? 0);
    const step = Math.max(1, Math.ceil(n / Math.max(1, max)));
    const particles = [];
    for (let i = 0; i < n; i += step) {
      const o = (a[i] ?? 0) * 16;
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

  dispose(): void {
    if (this.dead_) return;
    this.dead_ = true;
    for (const rev of [...this.waiters.keys()]) this.resolve(rev, 'disposed', null);
    for (const b of [
      this.particles,
      this.counters,
      this.countersRead,
      this.args,
      this.dead,
      ...this.alive,
      this.laneBuf,
      this.updBuf,
      this.laneStage,
      this.updStage,
      ...this.fallbacks.values(),
    ])
      b.destroy();
    this.trails?.dispose();
    disposeLaneTimer(this.timer);
  }
}
