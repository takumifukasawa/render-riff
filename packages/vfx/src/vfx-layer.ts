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
} from '@render-riff/gpu-pass';
import { acquireSharedResource } from '@render-riff/gpu-pass';
import { sharedSlots } from './codegen';
import { capacityLaneGpu, type LaneGpu, type LaneGpuStats, type LaneStepInput, sampleMotionLaneGpu, sampleParticlesLaneGpu, getStatsLaneGpu, createLaneGpu, applyUpdateLaneGpu, supersedeLaneGpu, simulateLaneGpu, drawTransparentLaneGpu, afterSubmitLaneGpu, disposeLaneGpu } from './gpu/lane-gpu';
import { applyLaneParam, laneParamSchema, THROTTLE_PARAM } from './lane-params';
import { DEFAULT_LANE_CONFIG, effectForLane, LaneController, type LaneConfig, createLaneController, setThrottleLaneController, idLaneController, sleepingLaneController, throttleLaneController, frameLaneController } from './lanes';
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

export class VfxLayer<
  O extends VfxApplyOutcome = VfxApplyOutcome,
  D extends VfxDiagnostic = VfxDiagnostic,
> implements Pass {
  readonly name = 'vfx-lanes';
  readonly slot = 'transparent' as const;
  private readonly config: LaneConfig;
  private readonly lanes: Lane<O, D>[];
  private device: GPUDevice | null = null;
  private lastFrameId: number | null = null;

  constructor(private readonly o: VfxLayerOptions<O, D> = {}) {
    this.config = o.config ?? DEFAULT_LANE_CONFIG;
    this.lanes = this.config.lanes.map((entry, i) => {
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
    });
  }

  laneIds(): string[] {
    return this.lanes.map((l) => idLaneController(l.ctl));
  }

  /** The lane's ParamSet (schema id = registry namespace `vfx.<effect id>`). */
  params(id: string): ParamSet {
    return this.lane(id).params;
  }

  /** Every lane's ParamSet (register them on the host's ParamRegistry). */
  paramSets(): ParamSet[] {
    return this.lanes.map((l) => l.params);
  }

  private lane(id: string): Lane<O, D> {
    const l = this.lanes.find((x) => idLaneController(x.ctl) === id);
    if (!l) throw new Error(`no VFX lane "${id}"`);
    return l;
  }

  /** Any lane awake (dispatching / drawing)? */
  anyAwake(): boolean {
    return this.lanes.some((l) => !sleepingLaneController(l.ctl));
  }

  /** Same as `params(id).set('throttle', v)` (clamped to 0..1; non-finite = 0). */
  setThrottle(id: string, v: number): void {
    setParamAny(this.lane(id).params, THROTTLE_PARAM, finiteOr0(v));
  }

  updateSource(id: string): string {
    return this.lane(id).source;
  }

  diagnostics(id: string): readonly D[] {
    return this.lane(id).diagnostics;
  }

  /** Compile + swap a lane's `update` GLSL (null when the lane has no GPU yet or no compiler). */
  async applyUpdate(id: string, glsl: string): Promise<O | null> {
    const l = this.lane(id);
    l.source = glsl;
    if (!l.apply) return null;
    return l.apply.apply(glsl);
  }

  async sampleMotion(id: string) {
    const g = this.lane(id).gpu;
    return g ? sampleMotionLaneGpu(g) : null;
  }

  /** Dev / e2e: up to `max` alive particles of a lane (null before its GPU exists). */
  async sampleParticles(id: string, max = 2000) {
    const g = this.lane(id).gpu;
    return g ? sampleParticlesLaneGpu(g, max) : null;
  }

  stats(): VfxLaneStats[] {
    return this.lanes.map((l) => {
      const g = (l.gpu ? getStatsLaneGpu(l.gpu) : undefined) ?? {
        alive: null,
        spawned: null,
        requested: null,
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

  private attach(device: GPUDevice): void {
    this.device = device;
    for (const l of this.lanes) {
      const gpu = createLaneGpu(device, l.ctl.effect, undefined, l.shared);
      l.gpu = gpu;
      const factory = this.o.liveUpdate;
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
            this.o.onDiagnostics?.(id, list);
          },
        );
        void l.apply.apply(l.source).then((r) => {
          (this.o.log ?? console).info(`[vfx] ${id} update rev ${r.revision}: ${r.status}`);
        });
      }
    }
  }

  /**
   * Compute node (T406): once per frame, one dispatch set per fixed step due (`sim.steps`, the
   * host's TimeAccumulator) with `sim.fixedDt`, game camera. All lane state advances here and
   * nowhere else; the draw hook only draws it.
   */
  simulate(encoder: GPUCommandEncoder, sim: SimContext): void {
    if (this.device !== sim.device) {
      this.releaseGpu();
      this.attach(sim.device);
    }
    if (sim.steps <= 0) return; // no simulated time: nothing advances (lanes keep drawing)
    // Spawn reads the capture only once RGB + depth + pose of a frame are live.
    const c = sim.capture;
    const capture: CaptureTextures | null =
      c.hasRgb && c.hasDepth && sim.cam.hasCapture && c.frameId !== null ? c : null;
    const frameId = capture?.frameId ?? null;
    const refreshed = frameId !== null && frameId !== this.lastFrameId;
    this.lastFrameId = frameId;
    const midi = this.o.midiSlots?.() ?? null;
    for (const l of this.lanes) {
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
      if (l.gpu) simulateLaneGpu(l.gpu, encoder, {
        fixedDt: sim.fixedDt,
        throttle: throttleLaneController(l.ctl),
        steps,
        midi,
        camera: sim.cameraBuffer,
        capture,
      });
    }
  }

  /**
   * Draw hook, `transparent` queue: draws every awake lane's current state with this view's
   * camera buffer. Never simulates: call it for any number of views.
   */
  drawTransparent(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void {
    for (const l of this.lanes) if (l.gpu) drawTransparentLaneGpu(l.gpu, encoder, targets, ctx.cameraBuffer);
  }

  afterSubmit(): void {
    for (const l of this.lanes) if (l.gpu) afterSubmitLaneGpu(l.gpu);
  }

  private releaseGpu(): void {
    for (const l of this.lanes) {
      if (l.gpu) disposeLaneGpu(l.gpu);
      l.gpu = null;
      l.apply = null;
    }
    this.device = null;
  }

  destroy(): void {
    this.releaseGpu();
    this.lastFrameId = null;
  }

  /**
   * The layer is gone for good: destroy() plus release of the SharedUse registrations made in the
   * constructor (a registry that outlives the layer would otherwise keep ghost users that still
   * constrain `declare` / `provide`). `destroy()` alone keeps them: the host may start again.
   */
  dispose(): void {
    this.destroy();
    for (const l of this.lanes) {
      for (const u of l.shared.values()) u.release();
      l.shared.clear();
    }
  }
}

const finiteOr0 = (v: number | undefined): number =>
  v !== undefined && Number.isFinite(v) ? v : 0;
