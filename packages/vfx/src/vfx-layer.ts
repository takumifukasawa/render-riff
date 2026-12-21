/**
 * The VFX lanes as one `Pass` (@render-riff/gpu-pass) in the `transparent` slot, split (T406) into
 * a compute node (`simulate`: once per frame, one dispatch per fixed step, game camera) and a draw
 * hook (`drawTransparent`: per view, with that view's camera buffer, no simulation): resident lanes
 * from a lane config, each a LaneController (CPU: throttle, sleep, spawn request) + LaneGpu
 * (buffers, kernels, draw) + a ParamSet (`vfx.<effect id>`: throttle and the live node params,
 * lane-params.ts). GPU resources are created on the first `prepare` with the host's device and
 * released by `destroy` (re-created on the next `prepare`, so the host may stop and start again).
 * Draws depth-test against the depth target the opaque and background slots filled.
 *
 * Live editing of a lane's GLSL `update` is injected (`liveUpdate`): the package never imports
 * a compiler. The host gets a `LiveUpdateTarget` per lane (build + swap compiled WGSL, by
 * revision) and returns a controller whose `apply(glsl)` compiles (GLSL -> WGSL with the app's
 * compiler host), reports diagnostics and calls `target.applyCompute`.
 */
import {
  ParamSet,
  createParamSet,
  subscribeParams,
  setParamAny,
  reschemaParamSet,
  type ParamSchema,
} from '@render-riff/params';
import type {
  CaptureTextures,
  FrameContext,
  FrameTargets,
  Pass,
  SimContext,
  PipelineApplyResult,
  SharedResourceRegistry,
  SharedUse,
  ShadowTargets,
} from '@render-riff/gpu-pass';
import { acquireSharedResource, timelineClockOf } from '@render-riff/gpu-pass';
import { sharedSlots, type LaneShaders } from './codegen';
import {
  capacityLaneGpu,
  type LaneGpu,
  type LaneGpuStats,
  type LaneStepInput,
  sampleMotionLaneGpu,
  sampleParticlesLaneGpu,
  getStatsLaneGpu,
  createLaneGpu,
  createLaneGpuAsync,
  buildErrorsOf,
  handOverUpdateLaneGpu,
  takeOverLaneGpu,
  type LaneDrawFormats,
  type LaneTargetFormats,
  applyUpdateLaneGpu,
  supersedeLaneGpu,
  simulateLaneGpu,
  drawTransparentLaneGpu,
  drawOpaqueLaneGpu,
  drawShadowLaneGpu,
  castsShadowLaneGpu,
  litLaneGpu,
  afterSubmitLaneGpu,
  disposeLaneGpu,
  resetLaneGpu,
} from './gpu/lane-gpu';
import { applyLaneParam, laneParamSchema, THROTTLE_PARAM } from './lane-params';
import {
  DEFAULT_LANE_CONFIG,
  effectForLane,
  LaneController,
  type LaneConfig,
  createLaneController,
  setThrottleLaneController,
  idLaneController,
  sleepingLaneController,
  throttleLaneController,
  frameLaneController,
  burstLaneController,
} from './lanes';
import {
  createLaneSwap,
  frameLaneSwap,
  keepParticlesLane,
  requestLaneSwap,
  stagedLaneSwap,
  type LaneSwap,
} from './lane-swap';
import { resolveEffect } from './schema';
import type { LaneConfigEntry } from '@render-riff/features';
import { BUILTIN_EFFECTS } from './effects';
import { VFX_STAGES } from './blocks';
import { effectModules, type EffectDef, type ResolvedEffect } from './schema';

/** What a live-update controller may do with one lane's GPU `update` slot. */
export interface LiveUpdateTarget {
  /** Lane id (= effect id). */
  readonly laneId: string;
  /** Build the compiled `update` WGSL and swap it in at the next encoded frame (by revision). */
  applyCompute(wgsl: string, revision: number): Promise<PipelineApplyResult>;
  /** A newer revision was issued upstream (call before compiling, in issue order). */
  supersede(revision: number): void;
}

/** Minimal shapes the layer reads from the host's outcomes / diagnostics. */
export interface VfxApplyOutcome {
  revision: number;
  status: string;
}
export interface VfxDiagnostic {
  message: string;
}

export interface LiveUpdate<O extends VfxApplyOutcome> {
  apply(glsl: string): Promise<O>;
}

/** Injected per lane on GPU attach; `onDiagnostics` gets the full list of the current revision. */
export type LiveUpdateFactory<O extends VfxApplyOutcome, D extends VfxDiagnostic> = (
  target: LiveUpdateTarget,
  onDiagnostics: (list: readonly D[]) => void,
) => LiveUpdate<O>;

export interface VfxLaneStats extends LaneGpuStats {
  id: string;
  /** The effect the lane runs (G1d: lane id = entity id; the effect's `update` is shared). */
  effect: string;
  name: string;
  throttle: number;
  sleeping: boolean;
  capacity: number;
  diagnostics: number;
  firstDiagnostic: string | null;
}

export interface VfxLayerOptions<
  O extends VfxApplyOutcome = VfxApplyOutcome,
  D extends VfxDiagnostic = VfxDiagnostic,
> {
  config?: LaneConfig;
  /**
   * G1d: the lanes as instances (one per scene entity that references an effect file): lane id =
   * `id`, effect = `def` (with the entry's param overrides). Given = `config` is not read.
   */
  instances?: readonly VfxLaneInstance[];
  /** Effects the config may name (default: the built-in ones). */
  effects?: ReadonlyMap<string, EffectDef>;
  /** Live GLSL `update` editing; null / absent = the effect's built-in update only. */
  liveUpdate?: LiveUpdateFactory<O, D> | null;
  /** Live MIDI slots (read every frame for the `midi[16]` of the update uniform). */
  midiSlots?: () => ArrayLike<number>;
  /** Initial throttle per lane index (dev flag); default 0 = off. */
  initialThrottle?: readonly number[];
  onDiagnostics?: (laneId: string, list: readonly D[]) => void;
  log?: Pick<Console, 'info' | 'warn'>;
  /**
   * Host's shared-buffer registry (T308). Lanes whose blocks bind shared buffers (SplatDensity,
   * AvoidDensity -> `field.*`) register as users `vfx:<lane>` in the constructor: a provider
   * with another layout throws `SharedResourceMismatchError` there. Absent = those blocks see
   * zeroed fallback buffers and do nothing.
   */
  shared?: SharedResourceRegistry;
  /**
   * T414: the host is deferred (G-buffer + lighting): lanes with an opaque lit variant
   * (OutputMesh, the Voxels) draw through `drawOpaque` (register the layer's opaque view in the
   * host's opaque queue) and are skipped by `drawTransparent`. Default false (forward).
   */
  deferred?: boolean;
}

/** G1d: one lane of a layer: lane id `id` (the entity id) runs effect `def`. */
export type VfxLaneInstance = {
  id: string;
  def: EffectDef;
  /** Param overrides by module id (the lane config's); default none. */
  params?: LaneConfigEntry['params'];
};

interface Lane<O extends VfxApplyOutcome, D extends VfxDiagnostic> {
  ctl: LaneController;
  /** What the lane was created from (a rebuild re-applies its param overrides). */
  entry: VfxLaneInstance;
  /** One set for the lane's life: a rebuild replaces its schema in place (`reschemaParamSet`). */
  params: ParamSet;
  source: string;
  /** The current LaneGpu (= `swap`'s current). */
  gpu: LaneGpu | null;
  /** G1a: rebuilt lanes by revision (null while no GPU is attached). */
  swap: LaneSwap<LaneGpu> | null;
  /** What a built (not yet swapped in) LaneGpu brings along. */
  builds: Map<LaneGpu, LaneBuild>;
  /** Last revision issued by `rebuildLaneVfxLayer` (0 = none). */
  revision: number;
  /** Revision of the definition the lane runs (null = the one it was created with). */
  liveRevision: number | null;
  /** The latest rebuild failed (the lane keeps running the previous one); cleared by a swap. */
  error: { revision: number; errors: string[] } | null;
  apply: LiveUpdate<O> | null;
  diagnostics: readonly D[];
  shared: Map<string, SharedUse>;
}

interface LaneBuild {
  revision: number;
  effect: ResolvedEffect;
  schema: ParamSchema;
  shared: Map<string, SharedUse>;
  source: string;
}

/** Result of `rebuildLaneVfxLayer`. */
export type VfxRebuildResult =
  | {
      revision: number;
      /** `staged`: built, swapped in at the next simulated frame; `applied`: no GPU, swapped now. */
      status: 'staged' | 'applied';
      /** The new lane adopted the particle pool (else it starts empty), and why not. */
      kept: boolean;
      reason: string | null;
    }
  | { revision: number; status: 'stale' }
  | { revision: number; status: 'failed'; errors: string[] };

export interface VfxRebuildOptions {
  /** Edit the generated kernels (tests: a kernel that does not compile). */
  patchShaders?: ((s: LaneShaders) => LaneShaders) | null;
}
export type VfxLayer<
  O extends VfxApplyOutcome = VfxApplyOutcome,
  D extends VfxDiagnostic = VfxDiagnostic,
> = Pass & {
  readonly name: 'vfx-lanes';
  readonly slot: 'transparent';
  readonly config: LaneConfig;
  readonly lanes: Lane<O, D>[];
  /** Index of the next lane created (lane indices are never reused). */
  nextIndex: number;
  device: GPUDevice | null;
  lastFrameId: number | null;
  /** The host targets the layer last drew into (what a rebuild creates its draw pipelines for). */
  readonly formats: LaneDrawFormats;
  readonly o: VfxLayerOptions<O, D>;
};

export function createVfxLayer<
  O extends VfxApplyOutcome = VfxApplyOutcome,
  D extends VfxDiagnostic = VfxDiagnostic,
>(o: VfxLayerOptions<O, D> = {}): VfxLayer<O, D> {
  const config = o.config ?? DEFAULT_LANE_CONFIG;
  const instances: VfxLaneInstance[] = o.instances
    ? [...o.instances]
    : config.lanes.map((entry) => ({
        id: entry.effect,
        def: (o.effects ?? BUILTIN_EFFECTS).get(entry.effect) ?? missingEffect(entry.effect),
        params: entry.params,
      }));
  const self: VfxLayer<O, D> = {
    name: 'vfx-lanes',
    slot: 'transparent' as const,
    config,
    lanes: [],
    nextIndex: 0,
    device: null,
    lastFrameId: null,
    formats: { deferred: !!o.deferred },
    o,
    simulate: (encoder, sim) => simulateVfxLayer(self, encoder, sim),
    drawTransparent: (encoder, targets, ctx) =>
      drawTransparentVfxLayer(self, encoder, targets, ctx),
    drawOpaque: (encoder, targets, ctx) => drawOpaqueVfxLayer(self, encoder, targets, ctx),
    afterSubmit: () => afterSubmitVfxLayer(self),
    destroy: () => destroyVfxLayer(self),
  };
  for (const [i, inst] of instances.entries())
    self.lanes.push(createLane(self, inst, finiteOr0(o.initialThrottle?.[i])));
  return self;
}

function missingEffect(id: string): never {
  throw new Error(`unknown effect ${id}`);
}

function createLane<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  inst: VfxLaneInstance,
  throttle: number,
): Lane<O, D> {
  if (self.lanes.some((l) => idLaneController(l.ctl) === inst.id))
    throw new Error(`VFX lane "${inst.id}" exists`);
  const effect = effectForLane(
    { effect: inst.def.id, params: inst.params ?? {} },
    new Map([[inst.def.id, inst.def]]),
  );
  const ctl = createLaneController(self.nextIndex++, effect, inst.id);
  const params = createParamSet(laneParamSchema(effect, inst.id));
  subscribeParams(params, ({ id, value }) => {
    if (id === THROTTLE_PARAM) setThrottleLaneController(ctl, value as number);
    else applyLaneParam(ctl.effect, id, value);
  });
  setParamAny(params, THROTTLE_PARAM, throttle);
  const shared = new Map<string, SharedUse>();
  if (self.o.shared) {
    for (const { use } of sharedSlots(effectModules(effect)))
      shared.set(use.name, acquireSharedResource(self.o.shared, `vfx:${inst.id}`, use));
  }
  return {
    entry: inst,
    shared,
    ctl,
    params,
    source: effect.def.userUpdate.source,
    gpu: null,
    swap: null,
    builds: new Map(),
    revision: 0,
    liveRevision: null,
    error: null,
    apply: null,
    diagnostics: [],
  };
}

/**
 * G1d: add lane `inst.id` (a scene entity that references an effect file). With a GPU attached
 * its LaneGpu is created now (sync, like the first attach). Returns its ParamSet (register it on
 * the host's registry). Throws when the id exists or the effect does not resolve.
 */
export function addLaneVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  inst: VfxLaneInstance,
): ParamSet {
  const l = createLane(self, inst, 0);
  self.lanes.push(l);
  if (self.device) attachLaneVfxLayer(self, l, self.device);
  return l.params;
}

/**
 * G1d: remove lane `id` (its entity left the scene): its GPU state, shared-buffer users and
 * pending builds go with it. False when there is no such lane.
 */
export function removeLaneVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
): boolean {
  const i = self.lanes.findIndex((x) => idLaneController(x.ctl) === id);
  if (i < 0) return false;
  const l = self.lanes[i]!;
  self.lanes.splice(i, 1);
  releaseLaneGpu(l);
  l.revision++; // a rebuild in flight comes back stale
  for (const u of l.shared.values()) u.release();
  l.shared.clear();
  return true;
}

/** G1d: the ids of the lanes running effect `effectId`. */
export function lanesOfEffectVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  effectId: string,
): string[] {
  return self.lanes.filter((l) => l.ctl.effect.def.id === effectId).map((l) => l.ctl.id);
}

export function laneIdsVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): string[] {
  return self.lanes.map((l) => idLaneController(l.ctl));
}

/** The lane's ParamSet (schema id = registry namespace `vfx.<effect id>`). */
export function paramsVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
): ParamSet {
  return laneVfxLayer(self, id).params;
}

/** Every lane's ParamSet (register them on the host's ParamRegistry). */
export function paramSetsVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): ParamSet[] {
  return self.lanes.map((l) => l.params);
}

function laneVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
): Lane<O, D> {
  const l = self.lanes.find((x) => idLaneController(x.ctl) === id);
  if (!l) throw new Error(`no VFX lane "${id}"`);
  return l;
}

/** Any lane awake (dispatching / drawing)? */
export function anyAwakeVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): boolean {
  return self.lanes.some((l) => !sleepingLaneController(l.ctl));
}

/**
 * R416 `particles.reset`: every lane with GPU state kills all its particles on its next simulated
 * step (they respawn at the lane's rate). Lanes not attached yet have nothing to reset.
 */
export function resetVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): void {
  for (const l of self.lanes) {
    l.ctl.burst = 0; // RC01 (C2): a burst handed over but not yet stepped must not outlive the reset
    if (l.gpu) resetLaneGpu(l.gpu);
  }
}

/**
 * RC01 (C2): drop the bursts handed to lanes (`burstVfxLayer`) that no step has consumed yet,
 * keeping the particles alive (a script Restart / Stop: its requests end with the run).
 */
export function clearBurstsVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): void {
  for (const l of self.lanes) l.ctl.burst = 0;
}

/**
 * RC01 (CC2): the last simulated frame had a live capture (RGB + depth + pose). Lanes spawn from
 * it: a burst spawns nothing while this is false.
 */
export function captureLiveVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): boolean {
  return self.lastFrameId !== null;
}

/**
 * SC04b: n more particles on lane `id`'s next simulated step (`burstLaneController`: whatever the
 * Throttle, a sleeping lane wakes). False when the layer has no such lane.
 */
export function burstVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
  n: number,
): boolean {
  const l = self.lanes.find((x) => idLaneController(x.ctl) === id);
  if (!l) return false;
  burstLaneController(l.ctl, n);
  return true;
}

/** Same as `params(id).set('throttle', v)` (clamped to 0..1; non-finite = 0). */
export function setThrottleVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
  v: number,
): void {
  setParamAny(laneVfxLayer(self, id).params, THROTTLE_PARAM, finiteOr0(v));
}

export function updateSourceVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
): string {
  return laneVfxLayer(self, id).source;
}

export function diagnosticsVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
): readonly D[] {
  return laneVfxLayer(self, id).diagnostics;
}

/** Compile + swap a lane's `update` GLSL (null when the lane has no GPU yet or no compiler). */
export async function applyUpdateVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
  glsl: string,
): Promise<O | null> {
  const l = laneVfxLayer(self, id);
  l.source = glsl;
  if (!l.apply) return null;
  return l.apply.apply(glsl);
}

export async function sampleMotionVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
) {
  const g = laneVfxLayer(self, id).gpu;
  return g ? sampleMotionLaneGpu(g) : null;
}

/** Dev / e2e: up to `max` alive particles of a lane (null before its GPU exists). */
export async function sampleParticlesVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
  max = 2000,
) {
  const g = laneVfxLayer(self, id).gpu;
  return g ? sampleParticlesLaneGpu(g, max) : null;
}

export function statsVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): VfxLaneStats[] {
  return self.lanes.map((l) => {
    const g = (l.gpu ? getStatsLaneGpu(l.gpu) : undefined) ?? {
      alive: null,
      spawned: null,
      requested: null,
      reseeded: null,
      ms: null,
      timing: 'cpu' as const,
      updateRevision: null,
      trails: null,
      error: null,
    };
    return {
      ...g,
      id: idLaneController(l.ctl),
      effect: l.ctl.effect.def.id,
      name: l.ctl.effect.def.name,
      throttle: throttleLaneController(l.ctl),
      sleeping: sleepingLaneController(l.ctl),
      capacity: l.gpu ? capacityLaneGpu(l.gpu) : l.ctl.effect.def.capacity,
      diagnostics: l.diagnostics.length,
      firstDiagnostic: l.diagnostics[0]?.message ?? null,
    };
  });
}

/**
 * G1a: rebuild lane `laneId` from `def` (same id) off the frame path. The definition is resolved
 * and validated now; with a GPU attached, every pipeline is created async (`createLaneGpuAsync`,
 * the draw pipelines for the host targets the layer has drawn into) and the new lane swaps in at
 * the next simulated frame (latest revision wins; the old lane is destroyed after the GPU is done
 * with it). It adopts the particle pool when `keepParticlesLane` allows (Trails: with the strip
 * ring and event buffers, G1b). The lane's ParamSet keeps its id and its live values (`reschemaParamSet`), so MIDI /
 * timeline bindings stay. A failure (invalid definition, a kernel that does not compile) leaves
 * the running lane untouched and comes back `failed` with the messages (kernel: line:col ...).
 */
export async function rebuildLaneVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  laneId: string,
  def: EffectDef,
  opts: VfxRebuildOptions = {},
): Promise<VfxRebuildResult> {
  const l = laneVfxLayer(self, laneId);
  const revision = ++l.revision;
  const failed = (errors: string[]): VfxRebuildResult => {
    if (revision === l.revision) l.error = { revision, errors };
    return { revision, status: 'failed', errors };
  };
  const effectId = l.ctl.effect.def.id;
  if (def.id !== effectId) return failed([`id: expected "${effectId}", got "${def.id}"`]);
  let b: LaneBuild;
  try {
    const effect = resolveForLaneVfxLayer(self, l, def);
    b = {
      revision,
      effect,
      schema: laneParamSchema(effect, l.ctl.id),
      shared: acquireSharedVfxLayer(self, effect, l.ctl.id),
      source: effect.def.userUpdate.source,
    };
  } catch (e) {
    return failed(buildErrorsOf(e));
  }
  const keep = keepParticlesLane(l.ctl.effect, b.effect);
  const device = self.device;
  const swap = l.swap;
  if (!device || !swap || !l.gpu) {
    commitLaneVfxLayer(l, b);
    return { revision, status: 'applied', kept: false, reason: 'no GPU' };
  }
  const from = l.gpu;
  const adopt = keep.keep ? from : null;
  const r = await requestLaneSwap(
    swap,
    revision,
    async () => {
      let lane: LaneGpu;
      try {
        lane = await createLaneGpuAsync(device, b.effect, {
          sharedUses: b.shared,
          adopt,
          formats: self.formats,
          patchShaders: opts.patchShaders ?? null,
        });
      } catch (e) {
        releaseShared(b.shared);
        throw e;
      }
      if (l.swap !== swap) {
        // the GPU went away while building: nothing to swap into
        disposeLaneGpu(lane);
        releaseShared(b.shared);
        throw new Error('the layer lost its GPU while building');
      }
      l.builds.set(lane, b);
      return lane;
    },
    (lane) => discardBuildVfxLayer(l, lane),
  );
  if (r.status === 'failed') return failed(buildErrorsOf(r.error));
  if (r.status === 'stale') return r;
  return {
    revision,
    status: 'staged',
    kept: adopt !== null,
    reason: keep.keep ? null : keep.reason,
  };
}

/** G1a: the revision the lane runs and the latest failed rebuild (null = none since the swap). */
export function rebuildStateVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  id: string,
): { revision: number | null; error: { revision: number; errors: string[] } | null } {
  const l = laneVfxLayer(self, id);
  return { revision: l.liveRevision, error: l.error };
}

/** The lane's effect from `def`, with the lane config's param overrides of modules it still has. */
function resolveForLaneVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  l: Lane<O, D>,
  def: EffectDef,
): ResolvedEffect {
  const overrides = l.entry.params ?? {};
  if (Object.keys(overrides).length === 0) return resolveEffect(def);
  const ids = new Set(VFX_STAGES.flatMap((s) => def[s].map((n) => n.id)));
  const params: LaneConfigEntry['params'] = Object.fromEntries(
    Object.entries(overrides).filter(([id]) => ids.has(id)),
  );
  return effectForLane({ effect: def.id, params }, new Map([[def.id, def]]));
}

function acquireSharedVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  effect: ResolvedEffect,
  laneId: string,
): Map<string, SharedUse> {
  const shared = new Map<string, SharedUse>();
  if (!self.o.shared) return shared;
  try {
    for (const { use } of sharedSlots(effectModules(effect)))
      shared.set(use.name, acquireSharedResource(self.o.shared, `vfx:${laneId}`, use));
  } catch (e) {
    releaseShared(shared);
    throw e;
  }
  return shared;
}

function releaseShared(shared: Map<string, SharedUse>): void {
  for (const u of shared.values()) u.release();
  shared.clear();
}

/** A built lane that will never swap in (stale, or the layer released its GPU). */
function discardBuildVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  l: Lane<O, D>,
  lane: LaneGpu,
): void {
  const b = l.builds.get(lane);
  l.builds.delete(lane);
  disposeLaneGpu(lane);
  if (b) releaseShared(b.shared);
}

/** The lane now runs `b` (its effect, params, shared buffers, update source). */
function commitLaneVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  l: Lane<O, D>,
  b: LaneBuild,
): void {
  l.ctl.effect = b.effect;
  reschemaParamSet(l.params, b.schema);
  for (const d of b.schema.params)
    if (d.id !== THROTTLE_PARAM) applyLaneParam(b.effect, d.id, l.params.vals[d.id]!);
  releaseShared(l.shared);
  l.shared = b.shared;
  l.liveRevision = b.revision;
  l.error = null;
  if (b.source !== l.source) {
    l.source = b.source;
    void l.apply?.apply(b.source);
  }
}

/**
 * Frame boundary (before the compute): a staged rebuilt lane becomes current. It takes over the
 * adopted pool's position and the live `update` slot; the old lane is destroyed once the GPU has
 * finished the work submitted so far (nothing later uses it).
 */
function swapLaneVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  l: Lane<O, D>,
): void {
  if (!l.swap) return;
  const { current, retired } = frameLaneSwap(l.swap);
  if (!retired) return;
  const b = l.builds.get(current)!;
  l.builds.delete(current);
  takeOverLaneGpu(current);
  handOverUpdateLaneGpu(current, retired);
  l.gpu = current;
  commitLaneVfxLayer(l, b);
  const device = self.device;
  if (device) void device.queue.onSubmittedWorkDone().then(() => disposeLaneGpu(retired));
  else disposeLaneGpu(retired);
}

function sameFormats(
  prev: LaneTargetFormats | null | undefined,
  t: LaneTargetFormats,
): LaneTargetFormats {
  return prev && prev.colorFormat === t.colorFormat && prev.depthFormat === t.depthFormat
    ? prev
    : { colorFormat: t.colorFormat, depthFormat: t.depthFormat };
}

function attachVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  device: GPUDevice,
): void {
  self.device = device;
  for (const l of self.lanes) attachLaneVfxLayer(self, l, device);
}

function attachLaneVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  l: Lane<O, D>,
  device: GPUDevice,
): void {
  {
    const gpu = createLaneGpu(device, l.ctl.effect, undefined, l.shared);
    l.gpu = gpu;
    l.swap = createLaneSwap(gpu);
    const factory = self.o.liveUpdate;
    if (factory) {
      const id = idLaneController(l.ctl);
      // Always the lane's current LaneGpu: a rebuilt lane takes the update slot over.
      l.apply = factory(
        {
          laneId: id,
          applyCompute: (wgsl, rev) =>
            l.gpu ? applyUpdateLaneGpu(l.gpu, wgsl, rev) : Promise.reject(new Error('no GPU')),
          supersede: (rev) => {
            if (l.gpu) supersedeLaneGpu(l.gpu, rev);
          },
        },
        (list) => {
          l.diagnostics = list;
          self.o.onDiagnostics?.(id, list);
        },
      );
      void l.apply.apply(l.source).then((r) => {
        (self.o.log ?? console).info(`[vfx] ${id} update rev ${r.revision}: ${r.status}`);
      });
    }
  }
}

/**
 * Compute node (T406): once per frame, one dispatch set per fixed step due (`sim.steps`, the
 * host's TimeAccumulator) with `sim.fixedDt`, game camera. All lane state advances here and
 * nowhere else; the draw hook only draws it.
 */
export function simulateVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  encoder: GPUCommandEncoder,
  sim: SimContext,
): void {
  if (self.device !== sim.device) {
    releaseGpuVfxLayer(self);
    attachVfxLayer(self, sim.device);
  }
  for (const l of self.lanes) swapLaneVfxLayer(self, l); // G1a: frame boundary of rebuilt lanes
  if (sim.steps <= 0) return; // no simulated time: nothing advances (lanes keep drawing)
  // Spawn reads the capture only once RGB + depth + pose of a frame are live.
  const c = sim.capture;
  const capture: CaptureTextures | null =
    c.hasRgb && c.hasDepth && sim.cam.hasCapture && c.frameId !== null ? c : null;
  const frameId = capture?.frameId ?? null;
  const refreshed = frameId !== null && frameId !== self.lastFrameId;
  self.lastFrameId = frameId;
  const midi = self.o.midiSlots?.() ?? null;
  for (const l of self.lanes) {
    const steps: LaneStepInput[] = [];
    for (let i = 0; i < sim.steps; i++) {
      // a capture refresh bursts once (first step); rate spawning runs every step
      const f = frameLaneController(l.ctl, sim.fixedDt, refreshed && i === 0);
      steps.push({
        run: f.run,
        // the last step is the frame's time; earlier ones are one fixedDt apart before it
        time: sim.time - (sim.steps - 1 - i) * sim.fixedDt,
        spawnRequest: f.spawnRequest,
      });
    }
    if (l.gpu)
      simulateLaneGpu(l.gpu, encoder, {
        fixedDt: sim.fixedDt,
        throttle: throttleLaneController(l.ctl),
        steps,
        midi,
        camera: sim.cameraBuffer,
        capture,
        timeline: timelineClockOf(sim),
      });
  }
}

/**
 * Draw hook, `transparent` queue: draws every awake lane's current state with this view's
 * camera buffer. Never simulates: call it for any number of views.
 */
export function drawTransparentVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  ctx: FrameContext,
): void {
  self.formats.transparent = sameFormats(self.formats.transparent, targets);
  for (const l of self.lanes)
    if (l.gpu && !(self.o.deferred && litLaneGpu(l.gpu)))
      drawTransparentLaneGpu(l.gpu, encoder, targets, ctx.cameraBuffer);
}

/**
 * T414 draw hook, `opaque` queue of a deferred host (`deferred: true`): the lanes with a lit
 * variant (OutputMesh) draw into the G-buffer. The layer itself sits in the transparent slot,
 * so a host registers `opaqueViewVfxLayer(layer)` in its opaque queue to call this.
 */
export function drawOpaqueVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  ctx: FrameContext,
): void {
  if (!self.o.deferred) return;
  if (targets.gbuffer) self.formats.lit = sameFormats(self.formats.lit, targets);
  for (const l of self.lanes)
    if (l.gpu) drawOpaqueLaneGpu(l.gpu, encoder, targets, ctx.cameraBuffer);
}

/**
 * T415 draw hook for the host's shadow map (deferred hosts): the lit lanes (OutputMesh) draw
 * depth-only with the light's camera buffer (`ctx.cameraBuffer`).
 */
export function drawShadowVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  encoder: GPUCommandEncoder,
  targets: ShadowTargets,
  ctx: FrameContext,
): void {
  if (!self.o.deferred) return;
  self.formats.shadow = targets.depthFormat;
  for (const l of self.lanes)
    if (l.gpu) drawShadowLaneGpu(l.gpu, encoder, targets, ctx.cameraBuffer);
}

/**
 * T415: some lane draws lit (shadow-casting) output now. Their bounds are unknown on the CPU
 * (GPU particles), so the shadow fit keeps the camera frustum while this is true.
 */
export function castsShadowsVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): boolean {
  return !!self.o.deferred && self.lanes.some((l) => l.gpu !== null && castsShadowLaneGpu(l.gpu));
}

/**
 * The opaque-queue side of the layer (T414): a draw-only Pass, no simulate / prepare; T415: also
 * the shadow-map caster (`drawShadow`).
 */
export function opaqueViewVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): Pass & { readonly name: 'vfx-lanes-lit'; readonly slot: 'opaque' } {
  return {
    name: 'vfx-lanes-lit',
    slot: 'opaque',
    drawOpaque: (encoder, targets, ctx) => drawOpaqueVfxLayer(self, encoder, targets, ctx),
    drawShadow: (encoder, targets, ctx) => drawShadowVfxLayer(self, encoder, targets, ctx),
  };
}

export function afterSubmitVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): void {
  for (const l of self.lanes) if (l.gpu) afterSubmitLaneGpu(l.gpu);
}

function releaseGpuVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): void {
  for (const l of self.lanes) releaseLaneGpu(l);
  self.device = null;
}

function releaseLaneGpu<O extends VfxApplyOutcome, D extends VfxDiagnostic>(l: Lane<O, D>): void {
  const staged = l.swap ? stagedLaneSwap(l.swap) : null;
  if (staged) discardBuildVfxLayer(l, staged);
  if (l.gpu) disposeLaneGpu(l.gpu);
  l.gpu = null;
  l.swap = null; // builds in flight see another swap and dispose themselves
  l.apply = null;
}

export function destroyVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): void {
  releaseGpuVfxLayer(self);
  self.lastFrameId = null;
}

/**
 * The layer is gone for good: destroy() plus release of the SharedUse registrations made in the
 * constructor (a registry that outlives the layer would otherwise keep ghost users that still
 * constrain `declare` / `provide`). `destroy()` alone keeps them: the host may start again.
 */
export function disposeVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
): void {
  destroyVfxLayer(self);
  for (const l of self.lanes) {
    for (const u of l.shared.values()) u.release();
    l.shared.clear();
  }
}

const finiteOr0 = (v: number | undefined): number =>
  v !== undefined && Number.isFinite(v) ? v : 0;
