/**
 * The graph's pass shape. Like gpu-pass `Pass`, a pass gets everything through explicit inputs
 * and opens its own render / compute passes on the encoder; unlike it, it names the resources it
 * reads and writes (the graph hands out only those) and runs once per view it is selected for.
 *
 * Frame protocol (graph): for every view: allocate / reallocate resources -> `prepare(ctx)` for
 * every selected pass -> `encode(encoder, ctx)` for every selected pass in declaration order.
 * After the host submitted: `afterSubmit()` once per pass. `prepareFrame(frame)` runs once per
 * frame before any view (work that must not repeat per view: simulation, decision 0011 #4).
 *
 * A stage-3 `Pass` runs on the graph through `stage3Pass` (`@render-riff/render-graph/standard`).
 */
import type { BufferHandle, TextureHandle } from './resources';
import type { View } from './view';

export interface FrameInfo {
  /** Seconds (monotonic). */
  time: number;
  /** Seconds since the previous frame (0 on the first). */
  dt: number;
  frameIndex: number;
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
  frame: FrameInfo;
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
  /** Once per frame, before any view. */
  prepareFrame?(frame: FrameInfo, device: GPUDevice): void;
  /** Per view, before any encode of that view (uploads, pipeline / bind-group (re)creation). */
  prepare?(ctx: PassContext<V>): void;
  encode(encoder: GPUCommandEncoder, ctx: PassContext<V>): void;
  /** Once per frame after the host submitted (map readbacks). */
  afterSubmit?(): void;
  destroy?(): void;
}

export type PassPhase = 'prepareFrame' | 'prepare' | 'encode' | 'afterSubmit';

export interface GraphPassError {
  pass: string;
  phase: PassPhase;
  message: string;
  count: number;
  /** An encode threw (the encoder may hold an open pass): skipped until `graph.reset(name)`. */
  disabled: boolean;
}
