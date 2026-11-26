/**
 * Stage-3 GPU pass contract (T304; shaped for the stage-4 render graph). A pass owns its GPU
 * resources and pipelines but **no canvas, frame loop or swap chain**: the host (today the
 * stage-3 check view, `view/stage3-view.ts`; later the render graph) hands it everything
 * explicitly each frame.
 *
 *   host frame:  for p of passes: p.prepare(frameCtx)        // CPU work + queue writes
 *                encoder = device.createCommandEncoder()
 *                ...host passes (background, grid)...
 *                for p of passes: p.encode(encoder, targets) // compute and/or render passes
 *                submit
 *
 * `encode` may record compute passes and render passes into `targets` (load, never clear: the
 * host already cleared them). Capture textures are the host's (one decode/upload per frame id).
 */

export interface CaptureTextures {
  rgb: GPUTexture;
  /** r32float, metres; 0 / NaN = no depth. */
  depth: GPUTexture;
  /** r8uint, ARKit confidence 0..2; null when the frame has no confidence section. */
  confidence: GPUTexture | null;
  /** r8unorm person mask; null when absent. */
  mask: GPUTexture | null;
  /** Frame id of the textures' contents. */
  frameId: number;
}

export interface FrameContext {
  device: GPUDevice;
  /** Camera uniform block (camera/uniforms.ts, CAMERA_UNIFORM_BYTES), written for this frame. */
  camera: GPUBuffer;
  /** Seconds (performance.now based). */
  time: number;
  /** Seconds since the previous frame (0 on the first). */
  dt: number;
  /** null until depth + RGB of a capture frame are live. */
  capture: CaptureTextures | null;
}

export interface FrameTargets {
  color: GPUTextureView;
  colorFormat: GPUTextureFormat;
  depth: GPUTextureView;
  depthFormat: GPUTextureFormat;
  width: number;
  height: number;
}

export interface Stage3Pass {
  readonly name: string;
  prepare(ctx: FrameContext): void;
  encode(encoder: GPUCommandEncoder, targets: FrameTargets): void;
  /** After the host submitted the frame (map readbacks etc.). */
  afterSubmit?(): void;
  /** Release every GPU resource (the host's device may live on). */
  dispose(): void;
}
