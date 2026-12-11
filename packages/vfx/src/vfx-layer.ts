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
import { ParamSet, createParamSet, subscribeParams, setParamAny } from '@render-riff/params';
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
import { sharedSlots } from './codegen';
import {
  capacityLaneGpu,
  type LaneGpu,
  type LaneGpuStats,
  type LaneStepInput,
  sampleMotionLaneGpu,
  sampleParticlesLaneGpu,
  getStatsLaneGpu,
  createLaneGpu,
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
import type { EffectDef } from './schema';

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

interface Lane<O extends VfxApplyOutcome, D extends VfxDiagnostic> {
  ctl: LaneController;
  params: ParamSet;
  source: string;
  gpu: LaneGpu | null;
  apply: LiveUpdate<O> | null;
  diagnostics: readonly D[];
  shared: Map<string, SharedUse>;
}
export type VfxLayer<
  O extends VfxApplyOutcome = VfxApplyOutcome,
  D extends VfxDiagnostic = VfxDiagnostic,
> = Pass & {
  readonly name: 'vfx-lanes';
  readonly slot: 'transparent';
  readonly config: LaneConfig;
  readonly lanes: Lane<O, D>[];
  device: GPUDevice | null;
  lastFrameId: number | null;
  readonly o: VfxLayerOptions<O, D>;
};

export function createVfxLayer<
  O extends VfxApplyOutcome = VfxApplyOutcome,
  D extends VfxDiagnostic = VfxDiagnostic,
>(o: VfxLayerOptions<O, D> = {}): VfxLayer<O, D> {
  const config = o.config ?? DEFAULT_LANE_CONFIG;
  const self: VfxLayer<O, D> = {
    name: 'vfx-lanes',
    slot: 'transparent' as const,
    config,
    lanes: config.lanes.map((entry, i) => {
      const effect = effectForLane(entry, o.effects);
      const ctl = createLaneController(i, effect);
      const params = createParamSet(laneParamSchema(effect));
      subscribeParams(params, ({ id, value }) => {
        if (id === THROTTLE_PARAM) setThrottleLaneController(ctl, value as number);
        else applyLaneParam(effect, id, value);
      });
      setParamAny(params, THROTTLE_PARAM, finiteOr0(o.initialThrottle?.[i]));
      const shared = new Map<string, SharedUse>();
      if (o.shared) {
        const nodes = [effect.spawn, ...effect.initialize, ...effect.update, effect.output];
        for (const { use } of sharedSlots(nodes))
          shared.set(use.name, acquireSharedResource(o.shared, `vfx:${effect.def.id}`, use));
      }
      return {
        shared,
        ctl,
        params,
        source: effect.def.update.source,
        gpu: null,
        apply: null,
        diagnostics: [],
      };
    }),
    device: null,
    lastFrameId: null,
    o,
    simulate: (encoder, sim) => simulateVfxLayer(self, encoder, sim),
    drawTransparent: (encoder, targets, ctx) =>
      drawTransparentVfxLayer(self, encoder, targets, ctx),
    drawOpaque: (encoder, targets, ctx) => drawOpaqueVfxLayer(self, encoder, targets, ctx),
    afterSubmit: () => afterSubmitVfxLayer(self),
    destroy: () => destroyVfxLayer(self),
  };
  return self;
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
      name: l.ctl.effect.def.name,
      throttle: throttleLaneController(l.ctl),
      sleeping: sleepingLaneController(l.ctl),
      capacity: l.gpu ? capacityLaneGpu(l.gpu) : l.ctl.effect.def.capacity,
      diagnostics: l.diagnostics.length,
      firstDiagnostic: l.diagnostics[0]?.message ?? null,
    };
  });
}

function attachVfxLayer<O extends VfxApplyOutcome, D extends VfxDiagnostic>(
  self: VfxLayer<O, D>,
  device: GPUDevice,
): void {
  self.device = device;
  for (const l of self.lanes) {
    const gpu = createLaneGpu(device, l.ctl.effect, undefined, l.shared);
    l.gpu = gpu;
    const factory = self.o.liveUpdate;
    if (factory) {
      const id = idLaneController(l.ctl);
      l.apply = factory(
        {
          laneId: id,
          applyCompute: (wgsl, rev) => applyUpdateLaneGpu(gpu, wgsl, rev),
          supersede: (rev) => supersedeLaneGpu(gpu, rev),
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
  for (const l of self.lanes) {
    if (l.gpu) disposeLaneGpu(l.gpu);
    l.gpu = null;
    l.apply = null;
  }
  self.device = null;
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
