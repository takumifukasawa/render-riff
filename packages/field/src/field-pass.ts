/**
 * The 3D grid field as a stage-3 `Pass` (@render-riff/gpu-pass) in the `transparent` slot (a
 * compute node only, T406: `simulate` once per frame, one update step per fixed step; no draw),
 * registered **before** the VFX lanes so the particles read (AvoidDensity) and add to
 * (SplatDensity) this frame's field. Per frame (one encoder):
 *
 *   [clear on recentre / regrid]
 *   compute "field update"  fieldUpdate (live GLSL, or the built-in WGSL): density -> scratch
 *   copy scratch -> density
 *   compute "field splat"   depth points of a NEW capture frame (filter + unproject) atomicAdd
 *
 * then the VFX lanes' SplatDensity blocks add their particles, and the overlay debug pass
 * (debug-pass.ts) draws what accumulated. The density buffer is one stable `field.density`
 * (no ping-pong), so readers' bind groups only change when the grid is reallocated.
 *
 * Shared buffers: declares `field.density` and `field.grid` on the host's
 * SharedResourceRegistry at construction (a reader written against another layout fails right
 * there) and provides the GPU buffers on the first `prepare` (and again after a regrid).
 *
 * Live editing of `fieldUpdate` is injected (`liveUpdate`): the package never imports a compiler;
 * the host compiles the GLSL with the `fieldUpdate` template and calls `target.applyCompute`.
 */
import {
  buildPipeline,
  type Pass,
  type RevisionSlot,
  type SimContext,
  timelineClockOf,
  type PipelineApplyResult,
  type SharedResourceRegistry,
  createRevisionSlot,
  supersedeRevision,
  acceptRevision,
  isLatestRevision,
  stageRevision,
  revisionSlotCurrent,
  swapRevisionSlot,
  declareSharedResource,
  provideSharedResource,
} from '@render-riff/gpu-pass';
import { depthSplatAdd } from './fixed-point';
import {
  centerInFront,
  DEFAULT_FIELD_CELL,
  DEFAULT_FIELD_CENTER,
  DEFAULT_FIELD_SIZE,
  fitGrid,
  makeGrid,
  type FieldGrid,
  type Vec3,
} from './grid';
import {
  FIELD_DENSITY_CONTRACT,
  FIELD_GRID_BYTES,
  FIELD_GRID_CONTRACT,
  FIELD_UPDATE_LAYOUT,
  FIELD_UPDATE_PARAMS_BYTES,
  writeFieldGrid,
  writeFieldUpdateParams,
} from './layout';
import { createFieldParams, type FieldParamSet } from './params';
import { BUILTIN_UPDATE_WGSL, DEFAULT_FIELD_UPDATE, DEPTH_SPLAT_WGSL } from './shaders';
import {
  PassTimers,
  type TimingSource,
  createPassTimers,
  beginFramePassTimers,
  writesPassTimers,
  endPassTimers,
  endFramePassTimers,
  afterSubmitPassTimers,
  disposePassTimers,
} from './timer';
import { subscribeParams, paramValues, getParam } from '@render-riff/params';

export interface FieldLiveUpdateTarget {
  readonly id: string;
  applyCompute(wgsl: string, revision: number): Promise<PipelineApplyResult>;
  supersede(revision: number): void;
}
export interface FieldApplyOutcome {
  revision: number;
  status: string;
}
export interface FieldDiagnostic {
  message: string;
}
export type FieldLiveUpdateFactory<O extends FieldApplyOutcome, D extends FieldDiagnostic> = (
  target: FieldLiveUpdateTarget,
  onDiagnostics: (list: readonly D[]) => void,
) => { apply(glsl: string): Promise<O> };

export interface FieldPassOptions<
  O extends FieldApplyOutcome = FieldApplyOutcome,
  D extends FieldDiagnostic = FieldDiagnostic,
> {
  shared: SharedResourceRegistry;
  params?: FieldParamSet;
  center?: Vec3;
  /** Latest camera-to-world pose (column-major) for `recenterFromPose()` / `autoRecenter`. */
  pose?: () => ArrayLike<number> | null;
  /** Recentre in front of the phone on the first frame that has a pose. Default true. */
  autoRecenter?: boolean;
  liveUpdate?: FieldLiveUpdateFactory<O, D> | null;
  /**
   * RX1: the saved `fieldUpdate` is still being read: nothing is compiled until a text is applied
   * or `releaseUpdateFieldPass` is called (the built-in WGSL runs meanwhile). Default false.
   */
  holdUpdate?: boolean;
  midiSlots?: () => ArrayLike<number>;
  onDiagnostics?: (list: readonly D[]) => void;
  log?: Pick<Console, 'info' | 'warn'>;
  /** Grid error state changes (null = healthy), e.g. for a HUD. Fires on change only. */
  onError?: (message: string | null) => void;
}

/**
 * One GPU timestamp pair spans the whole field work of a frame (update pass begin .. last pass
 * end): short passes read 0 on some GPUs when timed one by one. `updateCpu` / `splatCpu` are the
 * per-pass encode times on the CPU.
 */
export type FieldTimingKey = 'field';

export interface FieldStats {
  dims: Vec3;
  cells: number;
  cell: number;
  center: Vec3;
  enabled: boolean;
  timing: TimingSource;
  ms: Record<FieldTimingKey, number | null> & {
    updateCpu: number | null;
    splatCpu: number | null;
  };
  updateRevision: number | null;
  /** Grid problem (clamped cell / rejected size), null when healthy. */
  error: string | null;
  diagnostics: number;
  firstDiagnostic: string | null;
}

type Waiter = (status: 'applied' | 'stale' | 'disposed', at: number | null) => void;

/** Most fixed steps one frame may record (staging slots); the host's catch-up cap is 2. */
export const MAX_FIELD_STEPS = 8;

const C = 0x4; // GPUShaderStage.COMPUTE (spec constant; module also loads in Node tests)

interface Gpu {
  device: GPUDevice;
  density: GPUBuffer;
  scratch: GPUBuffer;
  gridBuf: GPUBuffer;
  updBuf: GPUBuffer;
  /** One update-params slot per fixed step (copied into updBuf inside the encoder). */
  updStage: GPUBuffer;
  splatBuf: GPUBuffer;
  updLayout: GPUBindGroupLayout;
  splatLayout: GPUBindGroupLayout;
  builtin: GPUComputePipeline;
  splatP: GPUComputePipeline;
  updBind: GPUBindGroup;
  splatCache: { key: unknown[]; group: GPUBindGroup } | null;
  timers: PassTimers<FieldTimingKey>;
  cells: number;
}
export type FieldPass<
  O extends FieldApplyOutcome = FieldApplyOutcome,
  D extends FieldDiagnostic = FieldDiagnostic,
> = Pass & {
  readonly name: 'field';
  readonly slot: 'transparent';
  readonly params: FieldParamSet;
  grid_: FieldGrid;
  gpu: Gpu | null;
  clearPending: boolean;
  updateCpu: number | null;
  splatCpu: number | null;
  regridPending: boolean;
  centered: boolean;
  lastFrameId: number | null;
  source_: string;
  apply: { apply(glsl: string): Promise<O> } | null;
  /** `holdUpdate`, until the first apply / release. */
  held: boolean;
  diagnostics_: readonly D[];
  slotU: RevisionSlot<GPUComputePipeline>;
  error_: string | null;
  readonly waiters: Map<number, Waiter>;
  swappedRevision: number | null;
  pendingApplied: number | null;
  readonly gridData: ArrayBuffer;
  readonly updData: ArrayBuffer;
  readonly splatData: Uint32Array<ArrayBuffer>;
  readonly undeclare: (() => void)[];
  splatThisFrame: boolean;
  splatCount: number;
  disposed: boolean;
  readonly o: FieldPassOptions<O, D>;
};

export function createFieldPass<
  O extends FieldApplyOutcome = FieldApplyOutcome,
  D extends FieldDiagnostic = FieldDiagnostic,
>(o: FieldPassOptions<O, D>): FieldPass<O, D> {
  const self: FieldPass<O, D> = {
    name: 'field',
    slot: 'transparent' as const,
    params: o.params ?? createFieldParams(),
    grid_: undefined as unknown as FieldGrid, // set below (needs self)
    gpu: null,
    clearPending: true,
    updateCpu: null,
    splatCpu: null,
    regridPending: false,
    centered: false,
    lastFrameId: null,
    source_: DEFAULT_FIELD_UPDATE,
    apply: null,
    held: o.holdUpdate ?? false,
    diagnostics_: [],
    slotU: createRevisionSlot<GPUComputePipeline>(),
    error_: null,
    waiters: new Map<number, Waiter>(),
    swappedRevision: null,
    pendingApplied: null,
    gridData: new ArrayBuffer(FIELD_GRID_BYTES),
    updData: new ArrayBuffer(FIELD_UPDATE_PARAMS_BYTES),
    splatData: new Uint32Array(8),
    undeclare: [],
    splatThisFrame: false,
    splatCount: 0,
    disposed: false,
    o,
    simulate: (encoder, sim) => simulateFieldPass(self, encoder, sim),
    afterSubmit: () => afterSubmitFieldPass(self),
    destroy: () => destroyFieldPass(self),
  };
  self.grid_ = makeGridFieldPass(self, o.center ?? DEFAULT_FIELD_CENTER);
  self.undeclare.push(
    declareSharedResource(o.shared, {
      ...FIELD_DENSITY_CONTRACT,
      provider: self.name,
      elements: self.grid_.cells,
      description: 'Fixed-point density per cell (packages/field fixed-point.ts).',
    }),
    declareSharedResource(o.shared, {
      ...FIELD_GRID_CONTRACT,
      provider: self.name,
      elements: 1,
      description: 'Grid placement: origin, cell, dims, live flag (packages/field layout.ts).',
    }),
  );
  subscribeParams(self.params, ({ id }) => {
    if (id === 'size' || id === 'cell') self.regridPending = true;
  });
  return self;
}

/**
 * Grid for the current params at `center`. A request with too many cells gets a larger cell
 * (error state says so); an invalid one (NaN, <= 0) keeps the last valid size / cell. Never
 * throws, so `prepare()` cannot fail per frame because of a param.
 */
function makeGridFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  center: Vec3,
): FieldGrid {
  const p = paramValues(self.params);
  const size = p.size as unknown as Vec3;
  try {
    const { grid, clamped } = fitGrid({ size, cell: p.cell, center });
    setErrorFieldPass(
      self,
      clamped
        ? `field grid too large: cell enlarged ${p.cell} -> ${+grid.cell.toFixed(4)} m (${grid.cells} cells)`
        : null,
    );
    return grid;
  } catch (e) {
    setErrorFieldPass(self, `field grid rejected, keeping the last one: ${(e as Error).message}`);
    const last = self.grid_;
    if (last) {
      const lastSize = last.dims.map((d) => d * last.cell) as unknown as Vec3;
      return makeGrid({ size: lastSize, cell: last.cell, center });
    }
    return makeGrid({ size: DEFAULT_FIELD_SIZE, cell: DEFAULT_FIELD_CELL, center });
  }
}

function setErrorFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  message: string | null,
): void {
  if (message === self.error_) return;
  self.error_ = message;
  if (message) (self.o.log ?? console).warn(`[field] ${message}`);
  self.o.onError?.(message);
}

export function gridFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): FieldGrid {
  return self.grid_;
}

/** Move the box (world-anchored from then on) and clear it. */
export function recenterFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  center: Vec3,
): void {
  self.grid_ = makeGridFieldPass(self, center);
  self.clearPending = true;
  self.centered = true;
}

/** Recentre `recenterDistance` ahead of the latest phone pose; false without a pose. */
export function recenterFromPoseFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): boolean {
  const pose = self.o.pose?.();
  if (!pose) return false;
  recenterFieldPass(self, centerInFront(pose, getParam(self.params, 'recenterDistance')));
  return true;
}

export function sourceFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): string {
  return self.source_;
}

/**
 * RX1: the running `fieldUpdate` was handed to the compiler: the pass is attached to a GPU device
 * (it hands its source over on the first frame), or has no compiler to hand it to.
 */
export function updateSentFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): boolean {
  return !self.o.liveUpdate || (self.apply !== null && !self.held);
}

export function diagnosticsFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): readonly D[] {
  return self.diagnostics_;
}

/** Compile + swap `fieldUpdate` (null without a compiler or before the first prepare). */
export async function applyUpdateFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  glsl: string,
): Promise<O | null> {
  self.source_ = glsl;
  self.held = false;
  return self.apply ? self.apply.apply(glsl) : null;
}

export function statsFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): FieldStats {
  const t = self.gpu?.timers;
  return {
    dims: self.grid_.dims,
    cells: self.grid_.cells,
    cell: self.grid_.cell,
    center: self.grid_.center,
    enabled: getParam(self.params, 'enabled'),
    timing: t?.source ?? 'cpu',
    ms: { field: t?.ms.field ?? null, updateCpu: self.updateCpu, splatCpu: self.splatCpu },
    updateRevision: self.swappedRevision,
    error: self.error_,
    diagnostics: self.diagnostics_.length,
    firstDiagnostic: self.diagnostics_[0]?.message ?? null,
  };
}

/** Dev / tests: copy the density back (one readback, not for the frame loop). */
export async function readDensityFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): Promise<Uint32Array | null> {
  const g = self.gpu;
  if (!g) return null;
  const size = g.cells * 4;
  const rb = g.device.createBuffer({
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const enc = g.device.createCommandEncoder();
  enc.copyBufferToBuffer(g.density, 0, rb, 0, size);
  g.device.queue.submit([enc.finish()]);
  await rb.mapAsync(GPUMapMode.READ);
  const out = new Uint32Array(rb.getMappedRange().slice(0));
  rb.destroy();
  return out;
}

// --- live update ------------------------------------------------------------

function supersedeFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  revision: number,
): void {
  const { superseded, dropped } = supersedeRevision(self.slotU, revision);
  if (superseded && dropped?.revision != null)
    resolveFieldPass(self, dropped.revision, 'stale', null);
}

async function applyComputeFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  wgsl: string,
  revision: number,
): Promise<PipelineApplyResult> {
  const base = (
    status: PipelineApplyResult['status'],
    extra: Partial<PipelineApplyResult> = {},
  ): PipelineApplyResult => ({
    kind: 'compute',
    revision,
    status,
    messages: [],
    pipelineError: null,
    timings: { moduleMs: 0, compilationInfoMs: 0, pipelineMs: 0, firstFrameAt: null },
    deviceLost: null,
    ...extra,
  });
  const g = self.gpu;
  if (!g || self.disposed) return base('disposed');
  const { accepted, dropped } = acceptRevision(self.slotU, revision);
  if (!accepted) return base('stale');
  if (dropped?.revision != null) resolveFieldPass(self, dropped.revision, 'stale', null);
  const slot = self.slotU;
  const layout = g.device.createPipelineLayout({ bindGroupLayouts: [g.updLayout] });
  const built = await buildPipeline(g.device, wgsl, (module) =>
    g.device.createComputePipelineAsync({
      label: `field update r${revision}`,
      layout,
      compute: { module, entryPoint: 'main' },
    }),
  );
  const fields = {
    messages: built.messages,
    pipelineError: built.ok ? null : built.pipelineError,
    timings: { ...built.timings, firstFrameAt: null },
  };
  // a regrid replaces `self.gpu` but keeps the slot; a release starts a new one
  if (self.slotU !== slot || self.disposed) return base('disposed', fields);
  if (!isLatestRevision(self.slotU, revision)) return base('stale', fields);
  if (!built.ok) return base('failed', fields);
  return new Promise<PipelineApplyResult>((resolve) => {
    self.waiters.set(revision, (status, at) =>
      resolve(base(status, { ...fields, timings: { ...fields.timings, firstFrameAt: at } })),
    );
    stageRevision(self.slotU, revision, built.pipeline);
  });
}

function resolveFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  rev: number,
  status: 'applied' | 'stale' | 'disposed',
  at: number | null,
) {
  const w = self.waiters.get(rev);
  if (!w) return;
  self.waiters.delete(rev);
  w(status, at);
}

// --- GPU --------------------------------------------------------------------

function allocateFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  device: GPUDevice,
  timers?: PassTimers<FieldTimingKey>,
): Gpu {
  const cells = self.grid_.cells;
  const S = GPUBufferUsage.STORAGE;
  const D = GPUBufferUsage.COPY_DST;
  const Src = GPUBufferUsage.COPY_SRC;
  const U = GPUBufferUsage.UNIFORM;
  const buf = (label: string, size: number, usage: number) =>
    device.createBuffer({ label: `field ${label}`, size, usage });
  const density = buf('density', cells * 4, S | D | Src);
  const scratch = buf('scratch', cells * 4, S | Src);
  const gridBuf = buf('grid', FIELD_GRID_BYTES, U | D);
  const updBuf = buf('update params', FIELD_UPDATE_PARAMS_BYTES, U | D);
  const updStage = buf('update params stage', FIELD_UPDATE_PARAMS_BYTES * MAX_FIELD_STEPS, Src | D);
  const splatBuf = buf('splat params', 32, U | D);
  const L = FIELD_UPDATE_LAYOUT;
  const updLayout = device.createBindGroupLayout({
    label: 'field update',
    entries: [
      { binding: L.srcBinding, visibility: C, buffer: { type: 'storage' } },
      { binding: L.dstBinding, visibility: C, buffer: { type: 'storage' } },
      { binding: L.paramsBinding, visibility: C, buffer: { type: 'uniform' } },
    ],
  });
  const splatLayout = device.createBindGroupLayout({
    label: 'field splat',
    entries: [
      { binding: 0, visibility: C, buffer: { type: 'uniform' } },
      { binding: 1, visibility: C, buffer: { type: 'uniform' } },
      { binding: 2, visibility: C, buffer: { type: 'storage' } },
      { binding: 3, visibility: C, buffer: { type: 'uniform' } },
      { binding: 4, visibility: C, texture: { sampleType: 'unfilterable-float' } },
      { binding: 5, visibility: C, texture: { sampleType: 'float' } },
      { binding: 6, visibility: C, texture: { sampleType: 'float' } },
    ],
  });
  const compute = (label: string, code: string, layout: GPUBindGroupLayout) =>
    device.createComputePipeline({
      label,
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module: device.createShaderModule({ label, code }), entryPoint: 'main' },
    });
  const updBind = device.createBindGroup({
    layout: updLayout,
    entries: [
      { binding: L.srcBinding, resource: { buffer: density } },
      { binding: L.dstBinding, resource: { buffer: scratch } },
      { binding: L.paramsBinding, resource: { buffer: updBuf } },
    ],
  });
  return {
    device,
    density,
    scratch,
    gridBuf,
    updBuf,
    splatBuf,
    // Layouts with identical descriptors are group-equivalent: a live pipeline built against an
    // earlier one still accepts bind groups of this one (regrid keeps the swapped pipeline).
    updLayout,
    splatLayout,
    builtin: compute('field update (built-in)', BUILTIN_UPDATE_WGSL, updLayout),
    splatP: compute('field splat', DEPTH_SPLAT_WGSL, splatLayout),
    updBind,
    updStage,
    splatCache: null,
    timers: timers ?? createPassTimers(device, ['field'], 'field'),
    cells,
  };
}

function freeBuffersFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  g: Gpu,
): void {
  for (const b of [g.density, g.scratch, g.gridBuf, g.updBuf, g.updStage, g.splatBuf]) b.destroy();
}

function attachFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  device: GPUDevice,
): void {
  // A fresh apply controller restarts at revision 1: the slot's latestAccepted must restart too.
  self.slotU = createRevisionSlot<GPUComputePipeline>();
  self.gpu = allocateFieldPass(self, device);
  provideFieldPass(self);
  const factory = self.o.liveUpdate;
  if (factory) {
    self.apply = factory(
      {
        id: 'field',
        applyCompute: (wgsl, rev) => applyComputeFieldPass(self, wgsl, rev),
        supersede: (rev) => supersedeFieldPass(self, rev),
      },
      (list) => {
        self.diagnostics_ = list;
        self.o.onDiagnostics?.(list);
      },
    );
    if (!self.held) sendSourceFieldPass(self);
  }
}

function sendSourceFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): void {
  void self.apply?.apply(self.source_).then((r) => {
    (self.o.log ?? console).info(`[field] fieldUpdate rev ${r.revision}: ${r.status}`);
  });
}

/** `holdUpdate`: the saved text is known (or cannot be read): compile the pass's source now. */
export function releaseUpdateFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): void {
  if (!self.held) return;
  self.held = false;
  sendSourceFieldPass(self); // not attached yet: the attach sends it
}

function provideFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): void {
  const g = self.gpu!;
  provideSharedResource(self.o.shared, FIELD_DENSITY_CONTRACT.name, g.density, g.cells);
  provideSharedResource(self.o.shared, FIELD_GRID_CONTRACT.name, g.gridBuf, 1);
}

function regridFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): void {
  const g = self.gpu;
  self.grid_ = makeGridFieldPass(self, self.grid_.center);
  self.clearPending = true;
  if (!g || g.cells === self.grid_.cells) return;
  const old = g;
  self.gpu = allocateFieldPass(self, g.device, g.timers);
  provideFieldPass(self);
  freeBuffersFieldPass(self, old);
}

/**
 * Compute node (T406): once per frame, one update step per fixed step due (`sim.steps` x
 * `sim.fixedDt`, game camera). Per frame it also uploads the grid, recentres / regrids and
 * clears; the depth splat of a NEW capture frame runs once, after the first step.
 */
export function simulateFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  encoder: GPUCommandEncoder,
  sim: SimContext,
): void {
  if (self.gpu?.device !== sim.device) {
    releaseGpuFieldPass(self);
    attachFieldPass(self, sim.device);
  }
  if (self.regridPending) {
    self.regridPending = false;
    regridFieldPass(self);
  }
  if (self.o.autoRecenter !== false && !self.centered && sim.cam.hasCapture)
    recenterFromPoseFieldPass(self);
  const g = self.gpu!;
  const p = paramValues(self.params);
  writeFieldGrid(self.gridData, self.grid_, p.enabled);
  g.device.queue.writeBuffer(g.gridBuf, 0, self.gridData);
  if (self.clearPending) {
    encoder.clearBuffer(g.density);
    self.clearPending = false;
  }
  const steps = Math.min(sim.steps, MAX_FIELD_STEPS);
  if (steps <= 0) {
    // no simulated time this frame: the update and a pending capture splat wait for a step
    slotSwapFieldPass(self);
    return;
  }
  const c = sim.capture;
  const live = c.hasDepth && sim.cam.hasCapture && c.frameId !== null;
  const refreshed = live && c.frameId !== self.lastFrameId;
  if (live) self.lastFrameId = c.frameId;
  const splat = refreshed && p.enabled && p['depth.enabled'];
  self.splatThisFrame = splat;
  if (splat) {
    const s = self.splatData;
    s[0] = p['depth.gridCols'];
    s[1] = p['depth.gridRows'];
    s[2] = p['depth.minConfidence'];
    s[3] = (p['depth.includeHuman'] ? 1 : 0) | (p['depth.includeNonHuman'] ? 2 : 0);
    self.splatCount = s[0] * s[1];
    s[4] = depthSplatAdd(p['depth.weight'], self.splatCount);
    g.device.queue.writeBuffer(g.splatBuf, 0, s);
  }
  slotSwapFieldPass(self);
  if (!p.enabled) return;
  for (let i = 0; i < steps; i++) {
    writeFieldUpdateParams(self.updData, self.grid_, {
      time: sim.time - (steps - 1 - i) * sim.fixedDt,
      dt: sim.fixedDt,
      decay: p.decay,
      diffusion: p.diffusion,
      midi: self.o.midiSlots?.() ?? null,
      timeline: timelineClockOf(sim),
      timelineStep: { index: i, count: steps },
    });
    g.device.queue.writeBuffer(g.updStage, i * FIELD_UPDATE_PARAMS_BYTES, self.updData);
  }
  // The timestamp pair spans step 0's update (begin) .. the splat (end); without a splat that
  // update ends it. Later steps are untimed (the number is the cost of one step).
  beginFramePassTimers(g.timers, performance.now(), splat);
  for (let i = 0; i < steps; i++) {
    encoder.copyBufferToBuffer(
      g.updStage,
      i * FIELD_UPDATE_PARAMS_BYTES,
      g.updBuf,
      0,
      FIELD_UPDATE_PARAMS_BYTES,
    );
    const t0 = performance.now();
    const up = encoder.beginComputePass({
      label: 'field update',
      timestampWrites:
        i === 0 ? writesPassTimers(g.timers, 'field', splat ? 'begin' : 'both') : undefined,
    });
    up.setPipeline(revisionSlotCurrent(self.slotU)?.value ?? g.builtin);
    up.setBindGroup(0, g.updBind);
    up.dispatchWorkgroups(Math.ceil(g.cells / 64));
    up.end();
    const t1 = performance.now();
    if (i === 0) self.updateCpu = t1 - t0;
    encoder.copyBufferToBuffer(g.scratch, 0, g.density, 0, g.cells * 4);
    if (i === 0 && splat) {
      const sp = encoder.beginComputePass({
        label: 'field splat',
        timestampWrites: writesPassTimers(g.timers, 'field', 'end'),
      });
      sp.setPipeline(g.splatP);
      sp.setBindGroup(0, splatGroupFieldPass(self, g, sim));
      sp.dispatchWorkgroups(Math.ceil(self.splatCount / 64));
      sp.end();
      self.splatCpu = performance.now() - t1;
    } else if (i === 0) {
      self.splatCpu = null;
    }
  }
  endPassTimers(g.timers, 'field');
  endFramePassTimers(g.timers, encoder);
}

function slotSwapFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): void {
  const e = swapRevisionSlot(self.slotU);
  if (e?.revision == null) return;
  self.swappedRevision = e.revision;
  self.pendingApplied = e.revision;
}

function splatGroupFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
  g: Gpu,
  ctx: SimContext,
): GPUBindGroup {
  const key = [ctx.cameraBuffer, ctx.capture.version, g.density];
  if (g.splatCache && g.splatCache.key.every((k, i) => k === key[i])) return g.splatCache.group;
  const group = g.device.createBindGroup({
    layout: g.splatLayout,
    entries: [
      { binding: 0, resource: { buffer: ctx.cameraBuffer } },
      { binding: 1, resource: { buffer: g.gridBuf } },
      { binding: 2, resource: { buffer: g.density } },
      { binding: 3, resource: { buffer: g.splatBuf } },
      { binding: 4, resource: ctx.capture.depth },
      { binding: 5, resource: ctx.capture.confidence },
      { binding: 6, resource: ctx.capture.mask },
    ],
  });
  g.splatCache = { key, group };
  return group;
}

export function afterSubmitFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): void {
  if (self.pendingApplied !== null) {
    resolveFieldPass(self, self.pendingApplied, 'applied', performance.now());
    self.pendingApplied = null;
  }
  if (self.gpu) afterSubmitPassTimers(self.gpu.timers);
}

function releaseGpuFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): void {
  const g = self.gpu;
  if (!g) return;
  for (const rev of [...self.waiters.keys()]) resolveFieldPass(self, rev, 'disposed', null);
  self.slotU = createRevisionSlot<GPUComputePipeline>();
  self.swappedRevision = null;
  self.pendingApplied = null;
  freeBuffersFieldPass(self, g);
  disposePassTimers(g.timers);
  self.gpu = null;
  self.apply = null;
  self.clearPending = true;
  provideSharedResource(self.o.shared, FIELD_DENSITY_CONTRACT.name, null);
  provideSharedResource(self.o.shared, FIELD_GRID_CONTRACT.name, null);
}

export function destroyFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): void {
  releaseGpuFieldPass(self);
  self.lastFrameId = null;
}

/** Remove the shared declarations (the pass is gone for good). */
export function disposeFieldPass<O extends FieldApplyOutcome, D extends FieldDiagnostic>(
  self: FieldPass<O, D>,
): void {
  destroyFieldPass(self);
  self.disposed = true;
  for (const u of self.undeclare) u();
}
