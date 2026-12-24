/**
 * The graph's pass shape. Like gpu-pass `Pass`, a pass gets everything through explicit inputs
 * and opens its own render / compute passes on the encoder; unlike it, it names the resources it
 * reads and writes (the graph hands out only those) and runs once per view it is selected for.
 *
 * Frame protocol (graph): for every view: allocate / reallocate resources -> `prepare(ctx)` for
 * every selected pass -> `encode(encoder, ctx)` for every selected pass in declaration order.
 * After the host submitted: `afterSubmit()` once per pass. `prepareFrame(frame)` runs once per
 * frame before any view (uploads that must not repeat per view); `compute(encoder, frame)` then
 * records the per-fixed-step simulation once per frame, before any view's draw (decision 0011 #4).
 *
 * A stage-3 `Pass` runs on the graph through `stage3Pass` (`@render-riff/render-graph/standard`).
 */
import type { PassSource } from './capture';
import type { ActiveRect } from './dyn-res';
import type { BufferHandle, TextureHandle } from './resources';
import type { View } from './view';

export interface FrameInfo {
  /** Seconds (monotonic). */
  time: number;
  /** Seconds since the previous frame (0 on the first). */
  dt: number;
  frameIndex: number;
  /**
   * Fixed simulation steps due this frame (the host's TimeAccumulator, decision 0011 #12) and the
   * seconds per step. Optional: a graph run without a host clock counts as one step of `dt`.
   */
  steps?: number;
  fixedDt?: number;
  /**
   * TL09: the main director's seconds / dt this frame (the `timelineTime` / `timelineDeltaTime`
   * shader uniforms). Absent = no main director: each shader kind reads its own time / dt.
   */
  timelineTime?: number;
  timelineDt?: number;
}

/** Steps a compute hook must run this frame (see `FrameInfo`). */
export function frameSteps(f: FrameInfo): { steps: number; fixedDt: number } {
  return { steps: f.steps ?? 1, fixedDt: f.fixedDt ?? f.dt };
}

/** The resources a pass declared, for the current view. */
export interface PassResources {
  texture(name: string): TextureHandle;
  buffer(name: string): BufferHandle;
}

export interface PassContext<V = unknown> {
  device: GPUDevice;
  view: View<V>;
  /** The view's render size (base resolution x scale). */
  renderSize: { width: number; height: number };
  /**
   * T419: the sub-rect of the render targets this view draws into (the full target unless the
   * view has an `activeScale`). Passes viewport / sample within it (T419b); until they do, the
   * host keeps `activeScale` at 1, so every pass sees the full rect.
   */
  activeRect: ActiveRect;
  frame: FrameInfo;
  /**
   * Counts the frames of this view: one more than in the previous call = no frame of the view was
   * left out in between. A frame in which a pass threw in `compute` / `encode` counts twice: its
   * commands may have been dropped (a history written in it is not to be trusted).
   */
  viewRun: number;
  resources: PassResources;
}

export interface GraphPass<V = unknown> {
  readonly name: string;
  /** One of the graph's queues (DEFAULT_QUEUES unless the graph was built with others). */
  readonly queue: string;
  /** Resource names read / written (graph JSON, validation, `ctx.resources` access). */
  readonly reads?: readonly string[];
  readonly writes?: readonly string[];
  /** Restrict to these views (by name). Default: every view that runs the pass's queue. */
  readonly views?: readonly string[];
  /**
   * Runs user code (a grade slot, a full pass; T409): the panic `bypass` (decision 0011 #15)
   * skips these, together with the whole `post` queue, and draws the plain scene.
   */
  readonly user?: boolean;
  /**
   * The chain is complete without this pass (a user post pass, G5): when it throws only it is
   * skipped, and the host does not replace the whole post chain with the fallback blit.
   */
  readonly optional?: boolean;
  /** What the pass's shader is (built-in WGSL files / user function ids): the Frame Debugger (D401). */
  readonly source?: PassSource;
  /** Once per frame, before any view. */
  prepareFrame?(frame: FrameInfo, device: GPUDevice): void;
  /**
   * The compute node: once per frame, before any view draws, into the frame's single encoder.
   * Runs once per FIXED step due (`frameSteps(frame).steps`, possibly 0) and never per view, so a
   * second view draws the same simulated state without re-simulating (decision 0011 #4).
   * A throw disables the pass like an encode failure.
   */
  compute?(encoder: GPUCommandEncoder, frame: FrameInfo, device: GPUDevice): void;
  /** Per view, before any encode of that view (uploads, pipeline / bind-group (re)creation). */
  prepare?(ctx: PassContext<V>): void;
  /** The draw (per view). Absent on a compute-only node. */
  encode?(encoder: GPUCommandEncoder, ctx: PassContext<V>): void;
  /** Once per frame after the host submitted (map readbacks). */
  afterSubmit?(): void;
  /** The view was removed (`releaseGraphView`): free what the pass keeps for it. */
  releaseView?(view: string): void;
  destroy?(): void;
}

export type PassPhase = 'prepareFrame' | 'compute' | 'prepare' | 'encode' | 'afterSubmit';

export interface GraphPassError {
  pass: string;
  phase: PassPhase;
  message: string;
  count: number;
  /** An encode threw (the encoder may hold an open pass): skipped until `graph.reset(name)`. */
  disabled: boolean;
}
