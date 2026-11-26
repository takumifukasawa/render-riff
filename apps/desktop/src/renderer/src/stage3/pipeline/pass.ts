/**
 * Stage-3 render passes: a tiny shared shape so passes do not depend on the host (today the
 * check-view canvas loop in view/stage3-view.ts; the stage-4 render graph later).
 *
 * A pass gets everything through explicit inputs:
 * - `FrameContext`: device, the Camera uniform buffer (camera/uniforms.ts) + the CPU CameraFrame,
 *   the capture textures (sensor orientation) and the target formats / size.
 * - `FrameTargets`: the colour + depth views to draw into (with their formats).
 * It never reads the canvas, requestAnimationFrame or the view's state.
 *
 * Frame protocol (host): clear targets -> `prepare(ctx)` for every pass (uploads; create or
 * rebuild pipelines and bind groups) -> `encode(encoder, targets, ctx)` for every pass in slot
 * order -> submit -> `afterSubmit()` for every pass (map readbacks, timestamp resolves). Each pass
 * opens its own render (or compute) pass on `encoder`; render passes load and store the targets
 * (`beginLoadPass`), so the host owns clearing and the order is the registry's.
 */
import type { CameraFrame } from '../camera/camera-rig';

/**
 * Ordered slots (documented contract):
 * - opaque:      CG meshes. Depth less + write. (M2 cube)
 * - background:  real colour + projected LiDAR depth, LEqual + write, stochastic discard.
 *                After the opaques (Rcam4): writes frag_depth, so it goes after early-Z users.
 *                After it the depth buffer holds min(CG, real) for every later pass.
 * - transparent: particles (T304) and other blended CG; depth-test against CG + real, usually
 *                no depth write. Compute (simulate) work goes in the same pass's `encode`
 *                before its render pass, or in `prepare` via the queue.
 * - overlay:     debug / gizmo drawing (grid, axes, frustum, depth test pattern).
 */
export const PASS_SLOTS = ['opaque', 'background', 'transparent', 'overlay'] as const;
export type PassSlot = (typeof PASS_SLOTS)[number];

/** Capture-derived inputs, all in sensor orientation (one uv indexes every map). */
export interface CaptureTextures {
  /** Decoded JPEG, rgba8unorm. */
  rgb: GPUTextureView;
  /** LiDAR metres along -Z, r32float (0 = missing). Not filterable: textureLoad. */
  depth: GPUTextureView;
  /** Person mask, r8unorm. */
  mask: GPUTextureView;
  /**
   * ARConfidenceLevel 0..2 stored raw in r8unorm (x 255 to read; WGSL `round(v * 255.0)`). The one
   * representation for every pass. Frames without a confidence section: 1x1 of 2 (all high).
   */
  confidence: GPUTextureView;
  hasRgb: boolean;
  hasDepth: boolean;
  /** Frame id whose RGB + depth + pose are live (null before the first frame): new id = refresh. */
  frameId: number | null;
  /** Bumped whenever a texture object is replaced: rebuild bind groups when it changes. */
  version: number;
}

export interface FrameTargets {
  color: GPUTextureView;
  colorFormat: GPUTextureFormat;
  depth: GPUTextureView;
  depthFormat: GPUTextureFormat;
  width: number;
  height: number;
}

export interface FrameContext {
  device: GPUDevice;
  /** CPU copy of the camera this frame (already packed into `cameraBuffer`). */
  cam: CameraFrame;
  /** Camera uniform block, CAMERA_UNIFORM_BYTES (camera/uniforms.ts, paste CAMERA_WGSL). */
  cameraBuffer: GPUBuffer;
  capture: CaptureTextures;
  colorFormat: GPUTextureFormat;
  depthFormat: GPUTextureFormat;
  /** Seconds (performance.now based, monotonic). */
  time: number;
  /** Seconds since the previous frame (0 on the first). */
  dt: number;
  frameIndex: number;
}

export interface Pass {
  readonly name: string;
  readonly slot: PassSlot;
  /** Uploads and (re)creation of pipelines / bind groups. Called every frame before any encode. */
  prepare?(ctx: FrameContext): void;
  /** Records the pass into `encoder` (render passes: `beginLoadPass`). */
  encode(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void;
  /** After the host submitted the frame's encoder (map readbacks etc.). */
  afterSubmit?(): void;
  /** Releases GPU resources (host stop / device loss). */
  destroy?(): void;
}

/** Ordered set of passes: by slot, then by registration order within a slot. */
export class PassRegistry {
  private readonly list: Pass[] = [];

  add(p: Pass): () => void {
    if (this.list.some((x) => x.name === p.name)) throw new Error(`duplicate pass ${p.name}`);
    this.list.push(p);
    return () => this.remove(p.name);
  }

  remove(name: string): void {
    const i = this.list.findIndex((x) => x.name === name);
    if (i >= 0) this.list.splice(i, 1)[0]!.destroy?.();
  }

  get(name: string): Pass | undefined {
    return this.list.find((x) => x.name === name);
  }

  ordered(): Pass[] {
    const rank = (p: Pass) => PASS_SLOTS.indexOf(p.slot);
    // Array.prototype.sort is stable: registration order is kept within a slot
    return [...this.list].sort((a, b) => rank(a) - rank(b));
  }

  /** prepare() all, then encode() all, in order. */
  run(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void {
    const passes = this.ordered();
    for (const p of passes) p.prepare?.(ctx);
    for (const p of passes) p.encode(encoder, targets, ctx);
  }

  /** afterSubmit() all, in order (the host calls it right after queue.submit). */
  afterSubmit(): void {
    for (const p of this.ordered()) p.afterSubmit?.();
  }

  destroy(): void {
    for (const p of this.list) p.destroy?.();
  }
}

/** Render pass that loads and stores both targets (the host cleared them). */
export function beginLoadPass(
  encoder: GPUCommandEncoder,
  t: FrameTargets,
  label: string,
): GPURenderPassEncoder {
  return encoder.beginRenderPass({
    label,
    colorAttachments: [{ view: t.color, loadOp: 'load', storeOp: 'store' }],
    depthStencilAttachment: { view: t.depth, depthLoadOp: 'load', depthStoreOp: 'store' },
  });
}

/** Clears colour and depth (depth to 1 = FAR). */
export function clearTargets(
  encoder: GPUCommandEncoder,
  t: FrameTargets,
  color: GPUColor = { r: 0.02, g: 0.02, b: 0.03, a: 1 },
): void {
  encoder
    .beginRenderPass({
      label: 'stage3 clear',
      colorAttachments: [{ view: t.color, clearValue: color, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: {
        view: t.depth,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    })
    .end();
}
