/**
 * The VFX lanes as one stage-3 `Pass` (pipeline/pass.ts) in the `transparent` slot: resident lanes from lanes.config.json, each
 * a LaneController (CPU: throttle, sleep, spawn request) + LaneGpu (buffers, kernels, draw), and
 * one apply controller per lane for the editable GLSL `update` (same compile -> diagnostics ->
 * swap path as stage 1, RevisionGate included). GPU resources are created on the first
 * `prepare` with the host's device and released by `destroy` (re-created on the next
 * `prepare`, so the host may stop and start again). Draws depth-test against the depth target the
 * opaque (M2 cube) and background (real depth) slots filled.
 */
import type { CompileRequest, CompileResponse } from '../../../../shared/compiler-protocol';
import { VFX_UPDATE_FRAGMENT_ID } from '../../../../shared/compiler-protocol';
import type { EditorDiagnostic } from '../../editor/diagnostics';
import {
  createApplyController,
  type ApplyController,
  type ApplyOutcome,
} from '../../live/apply-controller';
import type { CaptureTextures, FrameContext, FrameTargets, Pass } from '../pipeline/pass';
import { LaneGpu, type LaneGpuStats } from './gpu/lane-gpu';
import {
  applyMidiThrottles,
  DEFAULT_LANE_CONFIG,
  effectForLane,
  LaneController,
  type LaneConfig,
} from './lanes';

export interface VfxLaneStats extends LaneGpuStats {
  id: string;
  name: string;
  throttle: number;
  sleeping: boolean;
  capacity: number;
  diagnostics: number;
  firstDiagnostic: string | null;
}

export interface VfxLayerOptions {
  config?: LaneConfig;
  /** Compiler IPC (window.api.compiler.compile); null = no live update (tests, no preload). */
  compile: ((req: CompileRequest) => Promise<CompileResponse>) | null;
  /** Live MIDI slots (read every frame for the update uniform). */
  midiSlots?: () => ArrayLike<number>;
  /** Initial throttle per lane index (dev flag); default 0 = off. */
  initialThrottle?: readonly number[];
  onDiagnostics?: (laneId: string, list: readonly EditorDiagnostic[]) => void;
  log?: Pick<Console, 'info' | 'warn'>;
}

interface Lane {
  ctl: LaneController;
  source: string;
  gpu: LaneGpu | null;
  apply: ApplyController | null;
  diagnostics: readonly EditorDiagnostic[];
}

export class VfxLayer implements Pass {
  readonly name = 'vfx-lanes';
  readonly slot = 'transparent' as const;
  private readonly config: LaneConfig;
  private readonly lanes: Lane[];
  private device: GPUDevice | null = null;
  private lastFrameId: number | null = null;
  private prevMidi: Float32Array | null = null;

  constructor(private readonly o: VfxLayerOptions) {
    this.config = o.config ?? DEFAULT_LANE_CONFIG;
    this.lanes = this.config.lanes.map((entry, i) => {
      const effect = effectForLane(entry);
      const ctl = new LaneController(i, effect);
      ctl.setThrottle(o.initialThrottle?.[i] ?? 0);
      return { ctl, source: effect.def.update.source, gpu: null, apply: null, diagnostics: [] };
    });
  }

  laneIds(): string[] {
    return this.lanes.map((l) => l.ctl.id);
  }

  private lane(id: string): Lane {
    const l = this.lanes.find((x) => x.ctl.id === id);
    if (!l) throw new Error(`no VFX lane "${id}"`);
    return l;
  }

  /** Any lane awake (dispatching / drawing)? */
  anyAwake(): boolean {
    return this.lanes.some((l) => !l.ctl.sleeping);
  }

  setThrottle(id: string, v: number): void {
    this.lane(id).ctl.setThrottle(v);
  }

  /** MIDI slot change (midi/index.ts onMidiSlots): bound lanes follow their slot. */
  onMidi(slots: ArrayLike<number>): void {
    applyMidiThrottles(
      slots,
      this.lanes.map((l) => l.ctl),
      this.config,
      this.prevMidi ?? undefined,
    );
    this.prevMidi = Float32Array.from(slots);
  }

  updateSource(id: string): string {
    return this.lane(id).source;
  }

  diagnostics(id: string): readonly EditorDiagnostic[] {
    return this.lane(id).diagnostics;
  }

  /** Compile + swap a lane's `update` GLSL (null when the lane has no GPU yet or no compiler). */
  async applyUpdate(id: string, glsl: string): Promise<ApplyOutcome | null> {
    const l = this.lane(id);
    l.source = glsl;
    if (!l.apply) return null;
    return l.apply.apply(glsl);
  }

  async sampleMotion(id: string) {
    const g = this.lane(id).gpu;
    return g ? g.sampleMotion() : null;
  }

  stats(): VfxLaneStats[] {
    return this.lanes.map((l) => {
      const g = l.gpu?.getStats() ?? {
        alive: null,
        spawned: null,
        requested: null,
        ms: null,
        timing: 'cpu' as const,
        updateRevision: null,
      };
      return {
        ...g,
        id: l.ctl.id,
        name: l.ctl.effect.def.name,
        throttle: l.ctl.throttle,
        sleeping: l.ctl.sleeping,
        capacity: l.ctl.effect.def.capacity,
        diagnostics: l.diagnostics.length,
        firstDiagnostic: l.diagnostics[0]?.message ?? null,
      };
    });
  }

  private attach(device: GPUDevice): void {
    this.device = device;
    for (const l of this.lanes) {
      const gpu = new LaneGpu(device, l.ctl.effect);
      l.gpu = gpu;
      const compile = this.o.compile;
      if (compile) {
        const id = l.ctl.id;
        l.apply = createApplyController({
          compile,
          applyCompute: (wgsl, rev) => gpu.applyUpdate(wgsl, rev),
          supersede: (rev) => gpu.supersede(rev),
          onDiagnostics: (list) => {
            l.diagnostics = list;
            this.o.onDiagnostics?.(id, list);
          },
          sketchPath: `vfx/${id}`,
          displayPath: `vfx/${id}/update.glsl`,
          fragmentId: VFX_UPDATE_FRAGMENT_ID,
          log: this.o.log,
        });
        void l.apply.apply(l.source).then((r) => {
          (this.o.log ?? console).info(`[vfx] ${id} update rev ${r.revision}: ${r.status}`);
        });
      }
    }
  }

  prepare(ctx: FrameContext): void {
    if (this.device !== ctx.device) {
      this.releaseGpu();
      this.attach(ctx.device);
    }
    // Spawn reads the capture only once RGB + depth + pose of a frame are live.
    const c = ctx.capture;
    const capture: CaptureTextures | null =
      c.hasRgb && c.hasDepth && ctx.cam.hasCapture && c.frameId !== null ? c : null;
    const frameId = capture?.frameId ?? null;
    const refreshed = frameId !== null && frameId !== this.lastFrameId;
    this.lastFrameId = frameId;
    const midi = this.o.midiSlots?.() ?? null;
    for (const l of this.lanes) {
      const f = l.ctl.frame(ctx.dt, refreshed);
      l.gpu?.prepare({
        run: f.run,
        time: ctx.time,
        dt: ctx.dt,
        throttle: l.ctl.throttle,
        spawnRequest: f.spawnRequest,
        midi,
        camera: ctx.cameraBuffer,
        capture,
      });
    }
  }

  encode(encoder: GPUCommandEncoder, targets: FrameTargets): void {
    for (const l of this.lanes) l.gpu?.encode(encoder, targets);
  }

  afterSubmit(): void {
    for (const l of this.lanes) l.gpu?.afterSubmit();
  }

  private releaseGpu(): void {
    for (const l of this.lanes) {
      l.gpu?.dispose();
      l.gpu = null;
      l.apply = null;
    }
    this.device = null;
  }

  destroy(): void {
    this.releaseGpu();
    this.lastFrameId = null;
  }
}
