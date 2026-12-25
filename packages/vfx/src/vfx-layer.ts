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
 * G2a: the user GLSL is custom modules inside the effect (custom-module.ts): the app compiles the
 * module files and hands them over with the instance (`modules`) or a rebuild; the separate live
 * `update` kernel is gone.
 */
import {
  ParamSet,
  createParamSet,
  subscribeParams,
  setParamAny,
  reschemaParamSet,
  writeHeldParam,
  type ParamSchema,
} from '@render-riff/params';
import type {
  CaptureTextures,
  FrameContext,
  FrameTargets,
  Pass,
  SimContext,
  SharedResourceRegistry,
  SharedUse,
  ShadowTargets,
} from '@render-riff/gpu-pass';
import { acquireSharedResource } from '@render-riff/gpu-pass';
import { probeUnsupportedReason, sharedSlots, type LaneShaders } from './codegen';
import { probeStride, readProbeRows, type ProbeColumn, type ProbeRow } from './probe';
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
  takeOverLaneGpu,
  type LaneDrawFormats,
  type LaneTargetFormats,
  simulateLaneGpu,
  holdLaneGpu,
  drawTransparentLaneGpu,
  drawOpaqueLaneGpu,
  drawShadowLaneGpu,
  castsShadowLaneGpu,
  litLaneGpu,
  afterSubmitLaneGpu,
  disposeLaneGpu,
  resetLaneGpu,
  writeModelLaneGpu,
  setProbeStrideLaneGpu,
  type LaneProbeOptions,
} from './gpu/lane-gpu';
import { writeLaneHostParams, type FreeHostGlobals } from './effects/free-particles';
import { advanceLaneModel, createLaneModel, setLaneModel, type LaneModel } from './lane-model';
import {
  filterLaneOverrides,
  type DroppedLaneOverride,
  type FilteredLaneOverrides,
  type LaneOverrides,
} from './lane-overrides';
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
import { FREE_PARTICLES_EFFECT_ID, type LaneConfigEntry } from '@render-riff/features';
import { freeDrawCount } from './free/world';
import { BUILTIN_EFFECTS } from './effects';
import { VFX_STAGES } from './blocks';
import { effectModules, type EffectDef, type ResolvedEffect } from './schema';
import type { CustomModules } from './custom-module';
import { deviceLost } from './device-lost';

export interface VfxLaneStats extends LaneGpuStats {
  id: string;
  /** The effect the lane runs (G1d: lane id = entity id). */
  effect: string;
  name: string;
  throttle: number;
  sleeping: boolean;
  capacity: number;
  /** FU3: particles drawn now, for a lane whose Throttle is that count (`OutputFreePoint`). */
  drawn?: number;
  /** Messages of the latest failed rebuild (0 / null once a rebuild swaps in). */
  diagnostics: number;
  firstDiagnostic: string | null;
}

export interface VfxLayerOptions {
  config?: LaneConfig;
  /**
   * G1d: the lanes as instances (one per scene entity that references an effect file): lane id =
   * `id`, effect = `def` (with the entity's overrides). Given = `config` is not read.
   */
  instances?: readonly VfxLaneInstance[];
  /** Effects the config may name (default: the built-in ones). */
  effects?: ReadonlyMap<string, EffectDef>;
  /**
   * Initial live throttle per lane index (dev flag): a value above 0 is written over the lane's
   * default (its `throttle` override, else 0 = off).
   */
  initialThrottle?: readonly number[];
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
  /**
   * Called once per simulated frame before any lane steps, with the lanes of that frame (rebuilt
   * ones swapped in): the place to write what the steps read (`setLaneHostParamsVfxLayer`), a
   * lane's first step included.
   */
  beforeSteps?: (layer: VfxLayer) => void;
}

/** G1d: one lane of a layer: lane id `id` (the entity id) runs effect `def`. */
export type VfxLaneInstance = {
  id: string;
  def: EffectDef;
  /** G2a: the compiled custom module files of `def` (by stack entry id); default none. */
  modules?: CustomModules;
} & LaneOverrides;

interface Lane {
  ctl: LaneController;
  /** The definition the lane runs, as the file has it (overrides are not baked in). */
  source: LaneSource;
  /** The lane config's param overrides (strict, may name codegen params); null = scene lane. */
  readonly config: LaneConfigEntry['params'] | null;
  /** The entity's overrides as given, and how they fit `source` (`filterLaneOverrides`). */
  overrides: LaneOverrides;
  filtered: FilteredLaneOverrides;
  /** One set for the lane's life: a rebuild replaces its schema in place (`reschemaParamSet`). */
  params: ParamSet;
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
  shared: Map<string, SharedUse>;
  /** The lane's world transform; outlives its LaneGpu (rebuild, GPU re-attach). */
  readonly model: LaneModel;
  /** FU1: the last `setLaneHostParamsVfxLayer` values (null = never); a rebuild writes them again. */
  host: LaneHostValues | null;
  /** VX3: the value table is open (what was asked; the LaneGpu follows, `syncProbeVfxLayer`). */
  probe: LaneProbeOptions | null;
  /** The switch to / from the probe kernels failed; not tried again until something changes. */
  probeError: string | null;
  /** Rebuilds of this lane whose pipelines are being created. */
  building: number;
  /** RA1: the newest edit, when the GPU went away before it ran: built again on the next one. */
  interrupted: LaneSource | null;
}

/** `FreeHostGlobals` with own arrays. */
type LaneHostValues = { width: number; height: number; audio: Float32Array; midi: Float32Array };

type LaneSource = { def: EffectDef; modules: CustomModules };

/** `source` with a lane's overrides applied, and the param schema made from it. */
type ResolvedLane = {
  effect: ResolvedEffect;
  schema: ParamSchema;
  filtered: FilteredLaneOverrides;
};

interface LaneBuild {
  revision: number;
  source: LaneSource;
  /** The overrides `resolved` was made with (they may change until the commit). */
  overrides: LaneOverrides;
  resolved: ResolvedLane;
  shared: Map<string, SharedUse>;
  /** VX3: same definition, only the kernels switch: a failed edit's error stays. */
  probeOnly: boolean;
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
      /** The lane's overrides that do not fit the new definition (absent = all fit). */
      dropped?: DroppedLaneOverride[];
    }
  | { revision: number; status: 'stale' }
  | { revision: number; status: 'failed'; errors: string[] };

export interface VfxRebuildOptions {
  /** G2a: the compiled custom module files of the new `def` (default: the lane's current ones). */
  modules?: CustomModules;
  /** Edit the generated kernels (tests: a kernel that does not compile). */
  patchShaders?: ((s: LaneShaders) => LaneShaders) | null;
}
export type VfxLayer = Pass & {
  readonly name: 'vfx-lanes';
  readonly slot: 'transparent';
  readonly config: LaneConfig;
  readonly lanes: Lane[];
  /**
   * Lanes removed since the last submit: the frame being recorded may use their buffers, so they
   * are destroyed after its submit (`afterSubmitVfxLayer`), or with the layer's GPU state.
   */
  readonly retired: LaneGpu[];
  /** Index of the next lane created (lane indices are never reused). */
  nextIndex: number;
  device: GPUDevice | null;
  lastFrameId: number | null;
  /** The host targets the layer last drew into (what a rebuild creates its draw pipelines for). */
  readonly formats: LaneDrawFormats;
  readonly o: VfxLayerOptions;
};

export function createVfxLayer(o: VfxLayerOptions = {}): VfxLayer {
  const config = o.config ?? DEFAULT_LANE_CONFIG;
  const self: VfxLayer = {
    name: 'vfx-lanes',
    slot: 'transparent' as const,
    config,
    lanes: [],
    retired: [],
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
  const throttleOf = (i: number) => finiteOr0(o.initialThrottle?.[i]);
  if (o.instances)
    for (const [i, inst] of o.instances.entries())
      self.lanes.push(createLane(self, inst, throttleOf(i)));
  else
    for (const [i, entry] of config.lanes.entries()) {
      const effects = o.effects ?? BUILTIN_EFFECTS;
      effectForLane(entry, effects); // strict: an unknown effect / module / bad value throws
      const def = effects.get(entry.effect)!;
      self.lanes.push(createLane(self, { id: entry.effect, def }, throttleOf(i), entry.params));
    }
  return self;
}

function createLane(
  self: VfxLayer,
  inst: VfxLaneInstance,
  throttle: number,
  config: LaneConfigEntry['params'] | null = null,
): Lane {
  if (self.lanes.some((l) => idLaneController(l.ctl) === inst.id))
    throw new Error(`VFX lane "${inst.id}" exists`);
  const source: LaneSource = { def: inst.def, modules: inst.modules ?? new Map() };
  const overrides = laneOverridesOf(inst);
  const { effect, schema, filtered } = resolveLane(inst.id, source, config, overrides);
  const ctl = createLaneController(self.nextIndex++, effect, inst.id);
  const params = createParamSet(schema);
  setThrottleLaneController(ctl, params.vals[THROTTLE_PARAM] as number);
  subscribeParams(params, ({ id, value }) => {
    if (id === THROTTLE_PARAM) setThrottleLaneController(ctl, value as number);
    else applyLaneParam(ctl.effect, id, value);
  });
  if (throttle > 0) setParamAny(params, THROTTLE_PARAM, throttle);
  const shared = new Map<string, SharedUse>();
  if (self.o.shared) {
    for (const { use } of sharedSlots(effectModules(effect)))
      shared.set(use.name, acquireSharedResource(self.o.shared, `vfx:${inst.id}`, use));
  }
  return {
    source,
    config,
    overrides,
    filtered,
    shared,
    ctl,
    params,
    gpu: null,
    swap: null,
    builds: new Map(),
    revision: 0,
    liveRevision: null,
    error: null,
    model: createLaneModel(),
    host: null,
    probe: null,
    probeError: null,
    building: 0,
    interrupted: null,
  };
}

/**
 * G1d: add lane `inst.id` (a scene entity that references an effect file). With a GPU attached
 * its LaneGpu is created now (sync, like the first attach). Returns its ParamSet (register it on
 * the host's registry). Throws when the id exists or the effect does not resolve.
 */
export function addLaneVfxLayer(self: VfxLayer, inst: VfxLaneInstance): ParamSet {
  const l = createLane(self, inst, 0);
  self.lanes.push(l);
  if (self.device) attachLaneVfxLayer(self, l, self.device);
  return l.params;
}

/**
 * G1d: remove lane `id` (its entity left the scene): its shared-buffer users and pending builds go
 * with it, its GPU state after the next submit (this may run while a frame that already recorded
 * the lane's steps is being encoded). False when there is no such lane.
 */
export function removeLaneVfxLayer(self: VfxLayer, id: string): boolean {
  const i = self.lanes.findIndex((x) => idLaneController(x.ctl) === id);
  if (i < 0) return false;
  const l = self.lanes[i]!;
  self.lanes.splice(i, 1);
  releaseLaneGpu(l, (gpu) => self.retired.push(gpu));
  l.revision++; // a rebuild in flight comes back stale
  for (const u of l.shared.values()) u.release();
  l.shared.clear();
  return true;
}

/** G1d: the ids of the lanes running effect `effectId`. */
export function lanesOfEffectVfxLayer(self: VfxLayer, effectId: string): string[] {
  return self.lanes.filter((l) => l.ctl.effect.def.id === effectId).map((l) => l.ctl.id);
}

/** The effect definition lane `laneId` runs now, as the file has it (dev hook / tests). */
export function laneDefVfxLayer(self: VfxLayer, laneId: string): EffectDef {
  return laneVfxLayer(self, laneId).source.def;
}

export function laneIdsVfxLayer(self: VfxLayer): string[] {
  return self.lanes.map((l) => idLaneController(l.ctl));
}

/** The lane's ParamSet (schema id = registry namespace `vfx.<effect id>`). */
export function paramsVfxLayer(self: VfxLayer, id: string): ParamSet {
  return laneVfxLayer(self, id).params;
}

/** Every lane's ParamSet (register them on the host's ParamRegistry). */
export function paramSetsVfxLayer(self: VfxLayer): ParamSet[] {
  return self.lanes.map((l) => l.params);
}

function laneVfxLayer(self: VfxLayer, id: string): Lane {
  // called per lane and frame (`setLaneHostParamsVfxLayer`): no closure
  for (const l of self.lanes) if (idLaneController(l.ctl) === id) return l;
  throw new Error(`no VFX lane "${id}"`);
}

/**
 * Place lane `laneId`: `matrix` = its local -> world matrix (16 floats, column-major; the entity's
 * world matrix), applied to the particles when they are drawn. The simulation does not read it and
 * no particle is lost. Kept across a rebuild and a GPU re-attach; default identity. A non-finite
 * matrix is ignored. Throws for an unknown lane.
 */
export function setLaneModelVfxLayer(
  self: VfxLayer,
  laneId: string,
  matrix: ArrayLike<number>,
): void {
  const l = laneVfxLayer(self, laneId);
  if (setLaneModel(l.model, matrix) && l.gpu) writeModelLaneGpu(l.gpu, l.model);
}

/**
 * FU1: write what the host feeds lane `laneId` this frame (`resolution`, `audio[8]`, `midi[16]`)
 * into the `host*` params of its custom modules. They are not live params (`isHostParam`): this is
 * the only way to write them on a lane. No rebuild; the next step reads them. The values are copied
 * and kept across a rebuild. Nothing for an effect without such params. Throws for an unknown lane.
 */
export function setLaneHostParamsVfxLayer(
  self: VfxLayer,
  laneId: string,
  values: FreeHostGlobals,
): void {
  const l = laneVfxLayer(self, laneId);
  const h = (l.host ??= {
    width: 0,
    height: 0,
    audio: new Float32Array(8),
    midi: new Float32Array(16),
  });
  h.width = values.width;
  h.height = values.height;
  for (let i = 0; i < h.audio.length; i++) h.audio[i] = values.audio?.[i] ?? 0;
  for (let i = 0; i < h.midi.length; i++) h.midi[i] = values.midi?.[i] ?? 0;
  writeLaneHostParams(l.ctl.effect, h);
}

/** Any lane awake (dispatching / drawing)? */
export function anyAwakeVfxLayer(self: VfxLayer): boolean {
  return self.lanes.some((l) => !sleepingLaneController(l.ctl));
}

/**
 * R416 `particles.reset`: every lane with GPU state kills all its particles on its next simulated
 * step (they respawn at the lane's rate). Lanes not attached yet have nothing to reset.
 */
export function resetVfxLayer(self: VfxLayer): void {
  for (const l of self.lanes) {
    l.ctl.burst = 0; // RC01 (C2): a burst handed over but not yet stepped must not outlive the reset
    if (l.gpu) resetLaneGpu(l.gpu);
  }
}

/**
 * RC01 (C2): drop the bursts handed to lanes (`burstVfxLayer`) that no step has consumed yet,
 * keeping the particles alive (a script Restart / Stop: its requests end with the run).
 */
export function clearBurstsVfxLayer(self: VfxLayer): void {
  for (const l of self.lanes) l.ctl.burst = 0;
}

/**
 * RC01 (CC2): the last simulated frame had a live capture (RGB + depth + pose). Lanes spawn from
 * it: a burst spawns nothing while this is false.
 */
export function captureLiveVfxLayer(self: VfxLayer): boolean {
  return self.lastFrameId !== null;
}

/**
 * SC04b: n more particles on lane `id`'s next simulated step (`burstLaneController`: whatever the
 * Throttle, a sleeping lane wakes). False when the layer has no such lane.
 */
export function burstVfxLayer(self: VfxLayer, id: string, n: number): boolean {
  const l = self.lanes.find((x) => idLaneController(x.ctl) === id);
  if (!l) return false;
  burstLaneController(l.ctl, n);
  return true;
}

/** Same as `params(id).set('throttle', v)` (clamped to 0..1; non-finite = 0). */
export function setThrottleVfxLayer(self: VfxLayer, id: string, v: number): void {
  setParamAny(laneVfxLayer(self, id).params, THROTTLE_PARAM, finiteOr0(v));
}

export async function sampleMotionVfxLayer(self: VfxLayer, id: string) {
  const g = laneVfxLayer(self, id).gpu;
  return g ? sampleMotionLaneGpu(g) : null;
}

/** Dev / e2e: up to `max` alive particles of a lane (null before its GPU exists). */
export async function sampleParticlesVfxLayer(self: VfxLayer, id: string, max = 2000) {
  const g = laneVfxLayer(self, id).gpu;
  return g ? sampleParticlesLaneGpu(g, max) : null;
}

export function statsVfxLayer(self: VfxLayer): VfxLaneStats[] {
  return self.lanes.map((l) => {
    const g = (l.gpu ? getStatsLaneGpu(l.gpu) : undefined) ?? {
      alive: null,
      spawned: null,
      requested: null,
      reseeded: null,
      ms: null,
      timing: 'cpu' as const,
      trails: null,
      error: null,
    };
    const capacity = l.gpu ? capacityLaneGpu(l.gpu) : l.ctl.effect.def.capacity;
    return {
      ...g,
      id: idLaneController(l.ctl),
      effect: l.ctl.effect.def.id,
      name: l.ctl.effect.def.name,
      throttle: throttleLaneController(l.ctl),
      sleeping: sleepingLaneController(l.ctl),
      capacity,
      ...(l.ctl.effect.render.block.id === 'OutputFreePoint'
        ? { drawn: freeDrawCount(capacity, throttleLaneController(l.ctl)) }
        : {}),
      diagnostics: l.error?.errors.length ?? 0,
      firstDiagnostic: l.error?.errors[0] ?? null,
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
 * timeline bindings stay. The lane's overrides are applied to the new definition as they are when
 * it swaps in; the ones it has no live param for are `dropped`. A failure (invalid definition, a kernel that does not compile) leaves
 * the running lane untouched and comes back `failed` with the messages (kernel: line:col ...).
 * When the GPU goes away during the build (view closed, device lost) the edit is `stale`, not
 * failed; a layer that gets another GPU builds it again there.
 */
export async function rebuildLaneVfxLayer(
  self: VfxLayer,
  laneId: string,
  def: EffectDef,
  opts: VfxRebuildOptions = {},
): Promise<VfxRebuildResult> {
  return buildLaneVfxLayer(self, laneVfxLayer(self, laneId), def, opts, false);
}

/** The error of a build whose GPU went away (view closed, lane removed, device lost). */
const INTERRUPTED = new Error('the layer lost its GPU while building');

/** RA1: `l` runs on a GPU again: build the edit the last one did not get to run. */
function resumeLaneVfxLayer(self: VfxLayer, l: Lane): void {
  const s = l.interrupted;
  if (s && l.gpu) void buildLaneVfxLayer(self, l, s.def, { modules: s.modules }, false);
}

async function buildLaneVfxLayer(
  self: VfxLayer,
  l: Lane,
  def: EffectDef,
  opts: VfxRebuildOptions,
  probeOnly: boolean,
): Promise<VfxRebuildResult> {
  const revision = ++l.revision;
  if (!probeOnly) l.interrupted = null;
  const failed = (errors: string[]): VfxRebuildResult => {
    if (revision === l.revision) {
      if (probeOnly) l.probeError = errors.join('; ');
      else l.error = { revision, errors };
    }
    return { revision, status: 'failed', errors };
  };
  const effectId = l.ctl.effect.def.id;
  if (def.id !== effectId) return failed([`id: expected "${effectId}", got "${def.id}"`]);
  let b: LaneBuild;
  try {
    const source: LaneSource = { def, modules: opts.modules ?? l.source.modules };
    const resolved = resolveLane(l.ctl.id, source, l.config, l.overrides);
    b = {
      revision,
      source,
      overrides: l.overrides,
      resolved,
      shared: acquireSharedVfxLayer(self, resolved.effect, l.ctl.id),
      probeOnly,
    };
  } catch (e) {
    return failed(buildErrorsOf(e));
  }
  const { effect, filtered } = b.resolved;
  const dropped = filtered.dropped.length > 0 ? { dropped: filtered.dropped } : {};
  const keep = keepParticlesLane(l.ctl.effect, effect);
  const device = self.device;
  const swap = l.swap;
  if (!device || !swap || !l.gpu) {
    commitLaneVfxLayer(l, b);
    return { revision, status: 'applied', kept: false, reason: 'no GPU', ...dropped };
  }
  const from = l.gpu;
  const adopt = keep.keep ? from : null;
  l.building++;
  const r = await requestLaneSwap(
    swap,
    revision,
    async () => {
      let lane: LaneGpu;
      try {
        lane = await createLaneGpuAsync(device, effect, {
          sharedUses: b.shared,
          adopt,
          formats: self.formats,
          patchShaders: opts.patchShaders ?? null,
          probe: wantedProbe(l, effect, device),
        });
      } catch (e) {
        releaseShared(b.shared);
        throw (await deviceLost(device)) ? INTERRUPTED : e;
      }
      if (l.swap !== swap) {
        // the GPU went away while building: nothing to swap into
        disposeLaneGpu(lane);
        releaseShared(b.shared);
        throw INTERRUPTED;
      }
      l.builds.set(lane, b);
      return lane;
    },
    (lane) => discardBuildVfxLayer(l, lane),
  );
  l.building--;
  if (r.status === 'failed' && r.error === INTERRUPTED) {
    if (!probeOnly && revision === l.revision) {
      l.interrupted = b.source;
      if (l.swap !== swap) resumeLaneVfxLayer(self, l); // the next GPU is here already
    }
    return { revision, status: 'stale' };
  }
  if (r.status === 'failed') {
    // the GPU went away: the next attach builds the lane with what is asked then
    if (probeOnly && l.swap !== swap)
      return { revision, status: 'failed', errors: buildErrorsOf(r.error) };
    return failed(buildErrorsOf(r.error));
  }
  if (r.status === 'stale') return r;
  return {
    revision,
    status: 'staged',
    kept: adopt !== null,
    reason: keep.keep ? null : keep.reason,
    ...dropped,
  };
}

/** G1a: the revision the lane runs and the latest failed rebuild (null = none since the swap). */
export function rebuildStateVfxLayer(
  self: VfxLayer,
  id: string,
): { revision: number | null; error: { revision: number; errors: string[] } | null } {
  const l = laneVfxLayer(self, id);
  return { revision: l.liveRevision, error: l.error };
}

const storageLimit = (device: GPUDevice | null): number =>
  device?.limits?.maxStorageBuffersPerShaderStage ?? 8;

/** VX3: the probe a LaneGpu of `effect` gets now (null: table closed, or no buffer left for it). */
function wantedProbe(l: Lane, effect: ResolvedEffect, device: GPUDevice): LaneProbeOptions | null {
  if (!l.probe || probeUnsupportedReason(effect, storageLimit(device)) !== null) return null;
  // a smaller pool than when the table opened: keep every row inside it
  return { stride: Math.min(l.probe.stride, probeStride(Infinity, effect.def.capacity)) };
}

/**
 * VX3: open / close the value table of lane `laneId`. The lane is rebuilt from the definition it
 * runs with / without the probe kernels, off the frame path, and swaps in at a frame boundary
 * with its particles; a rebuild in flight (an edit) goes first and keeps the state asked here.
 * Kept across edits and a new device until closed. Without `stride` the rows are spread over the
 * particles alive now; opening an open table keeps its rows (another `stride` moves them, no
 * rebuild). Read it with `laneProbeVfxLayer`. Throws for an unknown lane.
 */
export function setLaneProbeVfxLayer(
  self: VfxLayer,
  laneId: string,
  on: boolean,
  o: { stride?: number } = {},
): void {
  const l = laneVfxLayer(self, laneId);
  if (!on) {
    if (l.probe) l.probeError = null;
    l.probe = null;
    return;
  }
  if (l.probe && o.stride === undefined) return;
  if (!l.probe) l.probeError = null;
  const stride =
    o.stride ?? probeStride(l.gpu?.stats.alive ?? null, l.gpu?.cap ?? l.ctl.effect.def.capacity);
  l.probe = { stride: Math.max(1, Math.floor(stride)) };
}

/**
 * Frame boundary, after the swap: the running LaneGpu follows what the table asks for. It waits
 * for an edit that is building or staged, so the edit is never superseded by a table.
 */
function syncProbeVfxLayer(self: VfxLayer, l: Lane): void {
  const gpu = l.gpu;
  if (!gpu || !self.device || (!l.probe && !gpu.probe)) return;
  if (l.building > 0 || (l.swap && stagedLaneSwap(l.swap))) return;
  const want = wantedProbe(l, l.ctl.effect, self.device);
  if (want && gpu.probe) setProbeStrideLaneGpu(gpu, want.stride);
  else if ((want || gpu.probe) && l.probeError === null)
    void buildLaneVfxLayer(self, l, l.source.def, {}, true);
}

/** VX3: what the value table of a lane shows now. */
export type LaneProbeResult =
  | { status: 'off' }
  /** The effect has no storage buffer left; it runs on without the probe. */
  | { status: 'unsupported'; reason: string }
  | { status: 'failed'; reason: string }
  /** The probe kernels are not running yet. */
  | { status: 'preparing' }
  /** They run, nothing was read back yet (at once with the next step; none while time is stopped). */
  | { status: 'waiting' }
  | {
      status: 'ok';
      /** Of the definition the columns belong to (`rebuildStateVfxLayer`). */
      revision: number | null;
      /** Lane frame (step) the rows show; it stands still while the lane sleeps or time is stopped. */
      frame: number;
      alive: number | null;
      capacity: number;
      stride: number;
      columns: readonly ProbeColumn[];
      /** At most 32 (layout.ts PROBE_ROWS), by slot. */
      rows: ProbeRow[];
    };

/** VX3: the latest rows of lane `laneId` (4 Hz, no GPU wait). Throws for an unknown lane. */
export function laneProbeVfxLayer(self: VfxLayer, laneId: string): LaneProbeResult {
  const l = laneVfxLayer(self, laneId);
  if (!l.probe) return { status: 'off' };
  const reason = probeUnsupportedReason(l.ctl.effect, storageLimit(self.device));
  if (reason !== null) return { status: 'unsupported', reason };
  if (l.probeError !== null) return { status: 'failed', reason: l.probeError };
  const p = l.gpu?.probe;
  if (!l.gpu || !p) return { status: 'preparing' };
  if (!p.read) return { status: 'waiting' };
  return {
    status: 'ok',
    revision: l.liveRevision,
    frame: p.read.frame,
    alive: l.gpu.stats.alive,
    capacity: l.gpu.cap,
    columns: p.columns,
    ...readProbeRows(p.read.bytes, p.columns, p.read.frame, l.gpu.cap),
  };
}

/** A lane counts as running this long after its last step (frames without a step are normal). */
export const LANE_RUNNING_MS = 500;

/**
 * VX3: lane `laneId` is being simulated now: awake, and it ran a step within `LANE_RUNNING_MS`.
 * False while time is stopped, the lane sleeps or no frame is drawn. Throws for an unknown lane.
 */
export function laneRunningVfxLayer(self: VfxLayer, laneId: string): boolean {
  const l = laneVfxLayer(self, laneId);
  return (
    l.gpu !== null && !sleepingLaneController(l.ctl) && l.gpu.now() - l.gpu.ranAt <= LANE_RUNNING_MS
  );
}

/** The overrides of `o` alone (a copy without its other keys). */
const laneOverridesOf = (o: LaneOverrides): LaneOverrides => ({
  ...(o.params !== undefined ? { params: o.params } : {}),
  ...(o.throttle !== undefined ? { throttle: o.throttle } : {}),
});

/**
 * Lane `laneId`'s effect from `source`: the lane config's overrides of modules it still has
 * (strict: a bad one throws), then the entity's overrides that fit. The overrides are written like
 * live values, so `effect.def` stays the file's. Throws only for an invalid definition / config.
 */
function resolveLane(
  laneId: string,
  { def, modules }: LaneSource,
  config: LaneConfigEntry['params'] | null,
  overrides: LaneOverrides,
): ResolvedLane {
  let effect: ResolvedEffect;
  if (config && Object.keys(config).length > 0) {
    const ids = new Set(VFX_STAGES.flatMap((s) => def[s].map((n) => n.id)));
    const params = Object.fromEntries(Object.entries(config).filter(([id]) => ids.has(id)));
    effect = effectForLane({ effect: def.id, params }, new Map([[def.id, def]]), modules);
  } else effect = resolveEffect(def, modules);
  const filtered = filterLaneOverrides(effect, overrides);
  for (const [id, v] of filtered.applied) if (id !== THROTTLE_PARAM) applyLaneParam(effect, id, v);
  const throttle = (filtered.applied.get(THROTTLE_PARAM) as number | undefined) ?? 0;
  return { effect, schema: laneParamSchema(effect, laneId, throttle), filtered };
}

/**
 * Replace the overrides of a live lane without a rebuild (its particles stay). The new values are
 * the ParamSet's defaults: a param whose override changed or went away is reset to its default,
 * every other param keeps its live value; a timeline-held param stays held and shown, its base
 * moves. A rebuild in flight takes the new overrides when it swaps in. Returns the overrides that
 * do not fit the effect (ignored). Throws for an unknown lane.
 */
export function setLaneOverridesVfxLayer(
  self: VfxLayer,
  laneId: string,
  overrides: LaneOverrides,
): DroppedLaneOverride[] {
  const l = laneVfxLayer(self, laneId);
  l.overrides = laneOverridesOf(overrides);
  // a separate resolve: the running effect holds the live values, not the file's
  takeResolvedLane(l, resolveLane(laneId, l.source, l.config, l.overrides));
  return l.filtered.dropped;
}

/** The overrides lane `laneId` ignores now, with why (after an add / a rebuild that swapped in). */
export function droppedOverridesVfxLayer(
  self: VfxLayer,
  laneId: string,
): readonly DroppedLaneOverride[] {
  return laneVfxLayer(self, laneId).filtered.dropped;
}

/**
 * The lane's ParamSet takes `r`'s schema, and the effect the lane runs (`l.ctl.effect`) the
 * resulting values. `reschemaParamSet` resets the params whose default changed; a changed override
 * also resets its param when the default comes out the same (override = the file's value).
 */
function takeResolvedLane(l: Lane, r: ResolvedLane): void {
  const p = l.params;
  const shown = new Map([...p.holds.keys()].map((id) => [id, p.vals[id]!]));
  const before = l.filtered.applied;
  const after = r.filtered.applied;
  reschemaParamSet(p, r.schema);
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const d = r.schema.get(id);
    if (!d || before.get(id) === after.get(id)) continue;
    const hold = p.holds.get(id);
    if (hold) hold.base = d.default;
    else setParamAny(p, id, d.default);
  }
  // the reschema shows a reset param's default even while it is held
  for (const [id, v] of shown) if (p.holds.has(id)) writeHeldParam(p, id, v);
  for (const d of r.schema.params)
    if (d.id !== THROTTLE_PARAM) applyLaneParam(l.ctl.effect, d.id, p.vals[d.id]!);
  l.filtered = r.filtered;
}

function acquireSharedVfxLayer(
  self: VfxLayer,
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
function discardBuildVfxLayer(l: Lane, lane: LaneGpu): void {
  const b = l.builds.get(lane);
  l.builds.delete(lane);
  disposeLaneGpu(lane);
  if (b) releaseShared(b.shared);
}

/** The lane now runs `b` (its effect, params, shared buffers, module files). */
function commitLaneVfxLayer(l: Lane, b: LaneBuild): void {
  l.source = b.source;
  l.ctl.effect = b.resolved.effect; // the object the built LaneGpu reads
  if (l.host) writeLaneHostParams(l.ctl.effect, l.host);
  takeResolvedLane(
    l,
    b.overrides === l.overrides
      ? b.resolved
      : resolveLane(l.ctl.id, b.source, l.config, l.overrides), // changed while it was building
  );
  releaseShared(l.shared);
  l.shared = b.shared;
  l.liveRevision = b.revision;
  if (!b.probeOnly) l.error = null;
  l.probeError = null;
}

/**
 * Frame boundary (before the compute): a staged rebuilt lane becomes current. It takes over the
 * adopted pool's position; the old lane is destroyed once the GPU has
 * finished the work submitted so far (nothing later uses it).
 */
function swapLaneVfxLayer(self: VfxLayer, l: Lane): void {
  if (!l.swap) return;
  const { current, retired } = frameLaneSwap(l.swap);
  if (!retired) return;
  const b = l.builds.get(current)!;
  l.builds.delete(current);
  takeOverLaneGpu(current);
  l.gpu = current;
  writeModelLaneGpu(current, l.model);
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

function attachVfxLayer(self: VfxLayer, device: GPUDevice): void {
  self.device = device;
  for (const l of self.lanes) attachLaneVfxLayer(self, l, device);
}

function attachLaneVfxLayer(self: VfxLayer, l: Lane, device: GPUDevice): void {
  {
    const gpu = createLaneGpu(
      device,
      l.ctl.effect,
      undefined,
      l.shared,
      wantedProbe(l, l.ctl.effect, device),
    );
    l.gpu = gpu;
    writeModelLaneGpu(gpu, l.model);
    l.swap = createLaneSwap(gpu);
  }
  resumeLaneVfxLayer(self, l);
}

/**
 * Compute node (T406): once per frame, one dispatch set per fixed step due (`sim.steps`, the
 * host's TimeAccumulator) with `sim.fixedDt`, game camera. All lane state advances here and
 * nowhere else; the draw hook only draws it.
 */
export function simulateVfxLayer(
  self: VfxLayer,
  encoder: GPUCommandEncoder,
  sim: SimContext,
): void {
  if (self.device !== sim.device) {
    releaseGpuVfxLayer(self);
    attachVfxLayer(self, sim.device);
  }
  for (const l of self.lanes) {
    swapLaneVfxLayer(self, l); // G1a: frame boundary of rebuilt lanes
    syncProbeVfxLayer(self, l);
  }
  self.o.beforeSteps?.(self);
  if (sim.steps <= 0) {
    // no simulated time: nothing advances, lanes keep drawing (`holdLaneGpu`)
    for (const l of self.lanes) if (l.gpu) holdLaneGpu(l.gpu, throttleLaneController(l.ctl));
    return;
  }
  // Spawn reads the capture only once RGB + depth + pose of a frame are live.
  const c = sim.capture;
  const capture: CaptureTextures | null =
    c.hasRgb && c.hasDepth && sim.cam.hasCapture && c.frameId !== null ? c : null;
  const frameId = capture?.frameId ?? null;
  const refreshed = frameId !== null && frameId !== self.lastFrameId;
  self.lastFrameId = frameId;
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
        camera: sim.cameraBuffer,
        capture,
      });
  }
}

/**
 * Draw hook, `transparent` queue: draws every awake lane's current state with this view's
 * camera buffer. Never simulates: call it for any number of views. The free particles come last
 * whatever the lane order: they add up over the other lanes (as when they were a pass of their own).
 */
export function drawTransparentVfxLayer(
  self: VfxLayer,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  ctx: FrameContext,
): void {
  self.formats.transparent = sameFormats(self.formats.transparent, targets);
  for (const last of [false, true])
    for (const l of self.lanes)
      if (
        l.gpu &&
        (l.ctl.effect.def.id === FREE_PARTICLES_EFFECT_ID) === last &&
        !(self.o.deferred && litLaneGpu(l.gpu))
      )
        drawTransparentLaneGpu(l.gpu, encoder, targets, ctx.cameraBuffer);
}

/**
 * T414 draw hook, `opaque` queue of a deferred host (`deferred: true`): the lanes with a lit
 * variant (OutputMesh) draw into the G-buffer. The layer itself sits in the transparent slot,
 * so a host registers `opaqueViewVfxLayer(layer)` in its opaque queue to call this.
 */
export function drawOpaqueVfxLayer(
  self: VfxLayer,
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
export function drawShadowVfxLayer(
  self: VfxLayer,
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
export function castsShadowsVfxLayer(self: VfxLayer): boolean {
  return !!self.o.deferred && self.lanes.some((l) => l.gpu !== null && castsShadowLaneGpu(l.gpu));
}

/**
 * The opaque-queue side of the layer (T414): a draw-only Pass, no simulate / prepare; T415: also
 * the shadow-map caster (`drawShadow`).
 */
export function opaqueViewVfxLayer(
  self: VfxLayer,
): Pass & { readonly name: 'vfx-lanes-lit'; readonly slot: 'opaque' } {
  return {
    name: 'vfx-lanes-lit',
    slot: 'opaque',
    drawOpaque: (encoder, targets, ctx) => drawOpaqueVfxLayer(self, encoder, targets, ctx),
    drawShadow: (encoder, targets, ctx) => drawShadowVfxLayer(self, encoder, targets, ctx),
  };
}

export function afterSubmitVfxLayer(self: VfxLayer): void {
  disposeRetiredVfxLayer(self);
  for (const l of self.lanes) {
    if (l.gpu) afterSubmitLaneGpu(l.gpu);
    // the frame's one advance of the previous model (every frame, also when no step ran)
    if (advanceLaneModel(l.model) && l.gpu) writeModelLaneGpu(l.gpu, l.model);
  }
}

function releaseGpuVfxLayer(self: VfxLayer): void {
  disposeRetiredVfxLayer(self); // a lane removed just before the view closed / the device went
  for (const l of self.lanes) releaseLaneGpu(l, disposeLaneGpu);
  self.device = null;
}

function disposeRetiredVfxLayer(self: VfxLayer): void {
  for (const gpu of self.retired.splice(0)) disposeLaneGpu(gpu);
}

/** Detach `l` from the GPU; `release` gets the LaneGpu it ran (a staged one was never recorded). */
function releaseLaneGpu(l: Lane, release: (gpu: LaneGpu) => void): void {
  const staged = l.swap ? stagedLaneSwap(l.swap) : null;
  if (staged) {
    const b = l.builds.get(staged);
    if (b && !b.probeOnly) l.interrupted = b.source;
    discardBuildVfxLayer(l, staged);
  }
  if (l.gpu) release(l.gpu);
  l.gpu = null;
  l.swap = null; // builds in flight see another swap and dispose themselves
}

export function destroyVfxLayer(self: VfxLayer): void {
  releaseGpuVfxLayer(self);
  self.lastFrameId = null;
}

/**
 * The layer is gone for good: destroy() plus release of the SharedUse registrations made in the
 * constructor (a registry that outlives the layer would otherwise keep ghost users that still
 * constrain `declare` / `provide`). `destroy()` alone keeps them: the host may start again.
 */
export function disposeVfxLayer(self: VfxLayer): void {
  destroyVfxLayer(self);
  for (const l of self.lanes) {
    for (const u of l.shared.values()) u.release();
    l.shared.clear();
  }
}

const finiteOr0 = (v: number | undefined): number =>
  v !== undefined && Number.isFinite(v) ? v : 0;
