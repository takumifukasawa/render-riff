/**
 * Render passes: a tiny shared shape so passes do not depend on the host (today the stage-3
 * check-view canvas loop in apps/desktop; the stage-4 render graph later) and packages
 * (`@render-riff/vfx`) can implement passes without importing the app.
 *
 * A pass gets everything through explicit inputs:
 * - `FrameContext<C>`: device, the Camera uniform buffer (camera-block.ts layout) + the host's CPU
 *   camera `C` (any shape with `hasCapture`; the app uses its CameraFrame), the capture textures
 *   (sensor orientation) and the target formats / size.
 * - `FrameTargets`: the colour + depth views to draw into (with their formats).
 * It never reads the canvas, requestAnimationFrame or the view's state.
 *
 * Frame protocol (host): clear targets -> `prepare(ctx)` for every pass (uploads; create or
 * rebuild pipelines and bind groups) -> `encode(encoder, targets, ctx)` for every pass in slot
 * order -> submit -> `afterSubmit()` for every pass (map readbacks, timestamp resolves). Each pass
 * opens its own render (or compute) pass on `encoder`; render passes load and store the targets
 * (`beginLoadPass`), so the host owns clearing and the order is the registry's.
 */
import type { GBufferTargets } from './gbuffer';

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
  /**
   * Decoded JPEG: stored rgba8unorm (sRGB-encoded bytes), bound as an `rgba8unorm-srgb` view, so
   * sampling returns SCENE-LINEAR Rec.709 (decision 0011 #9, T405; the hardware decodes before
   * filtering). Passes must not decode again. Hosts creating their own capture textures follow
   * the same rule (apps/desktop capture/capture-textures.ts).
   */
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
  /** The host's scene target: scene-linear (stage 4: rgba16float, color.ts). Write linear values. */
  color: GPUTextureView;
  colorFormat: GPUTextureFormat;
  depth: GPUTextureView;
  depthFormat: GPUTextureFormat;
  width: number;
  height: number;
  /**
   * T414: the view's G-buffer (gbuffer.ts), handed to the opaque / background slots of a deferred
   * host. Writers use `beginGBufferPass` + `GBUFFER_WGSL`; absent = a forward-only host.
   */
  gbuffer?: GBufferTargets;
}

/**
 * T415: where a `drawShadow` hook draws: a shadow map's depth view (depth-only; the provider
 * cleared it, the hook loads + stores it: `beginShadowPass`). The hook's `ctx.cameraBuffer` is
 * the LIGHT's Camera block (CAMERA_WGSL layout: draw with its `viewProj`).
 */
export interface ShadowTargets {
  depth: GPUTextureView;
  depthFormat: GPUTextureFormat;
  width: number;
  height: number;
}

/** A depth-only render pass into a shadow map (load + store). */
export function beginShadowPass(
  encoder: GPUCommandEncoder,
  t: ShadowTargets,
  label: string,
): GPURenderPassEncoder {
  return encoder.beginRenderPass({
    label,
    colorAttachments: [],
    depthStencilAttachment: { view: t.depth, depthLoadOp: 'load', depthStoreOp: 'store' },
  });
}

/** The least a pass may assume about the host's CPU camera. */
export interface PassCamera {
  /** True once a capture frame (pose + intrinsics) has been seen. */
  hasCapture: boolean;
}

export interface FrameContext<C extends PassCamera = PassCamera> {
  device: GPUDevice;
  /** CPU copy of the camera this frame (already packed into `cameraBuffer`). */
  cam: C;
  /** Camera uniform block, CAMERA_UNIFORM_BYTES (camera-block.ts, paste CAMERA_WGSL). */
  cameraBuffer: GPUBuffer;
  capture: CaptureTextures;
  colorFormat: GPUTextureFormat;
  depthFormat: GPUTextureFormat;
  /** Seconds (performance.now based, monotonic). */
  time: number;
  /** Seconds since the previous frame (0 on the first). */
  dt: number;
  frameIndex: number;
  /** TL09: main director seconds / dt (`timelineTime` uniform); absent = no main director. */
  timelineTime?: number;
  timelineDt?: number;
}

/**
 * What a pass's compute node gets (T406): once per frame, NOT per view. `steps` fixed steps of
 * `fixedDt` are due (0..maxSteps, the host's TimeAccumulator, decision 0011 #12); the pass
 * records one dispatch set per step into the frame's single encoder (before any view draws).
 * `cam` / `cameraBuffer` are the GAME camera's (camera-dependent simulation uses it, #4).
 */
export interface SimContext<C extends PassCamera = PassCamera> {
  device: GPUDevice;
  cam: C;
  cameraBuffer: GPUBuffer;
  capture: CaptureTextures;
  /** Host time at the end of this frame's steps (seconds, the one clock). */
  time: number;
  /** Seconds per step. The simulation depends on this only, never on the frame's real dt. */
  fixedDt: number;
  /** Steps due this frame (may be 0: draw hooks still draw the current state). */
  steps: number;
  frameIndex: number;
  /** TL09: the frame's main director seconds / dt, split over the steps; absent = none. */
  timelineTime?: number;
  timelineDt?: number;
}

/**
 * Per-queue draw hooks (T406). A hook only DRAWS the already simulated state into `targets`, with
 * the view's own camera (`ctx.cameraBuffer`): it never advances simulation state, so any number of
 * views can call it per frame. A pass implements the hooks of the queues it draws in; the graph
 * runs `drawOpaque` in the `opaque` queue, `drawTransparent` in `transparent` (the `encode` of a
 * pass is the hook of its `slot`). `drawShadow` (T415) is called by the host's shadow provider
 * (once per frame, game view) for every registered pass that has it: depth only, into
 * `ShadowTargets`, with the light's camera buffer as `ctx.cameraBuffer`.
 */
export interface DrawHooks<C extends PassCamera = PassCamera> {
  /** G-buffer draw (T414: the opaque queue of a deferred host). */
  drawOpaque?(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext<C>): void;
  /** Additive / alpha particles and other blended CG: depth-tested, forward. */
  drawTransparent?(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext<C>): void;
  /** Depth-only draw into a shadow map (T415; `ctx.cameraBuffer` = the light's Camera block). */
  drawShadow?(encoder: GPUCommandEncoder, targets: ShadowTargets, ctx: FrameContext<C>): void;
}

/** The hook the graph calls for a pass whose slot is `slot` (slots without a hook: `encode`). */
export const SLOT_DRAW_HOOK = {
  opaque: 'drawOpaque',
  transparent: 'drawTransparent',
} as const satisfies Partial<Record<PassSlot, keyof DrawHooks>>;

/**
 * A pass written against `PassCamera` (e.g. the VFX lanes) fits any host whose camera has more
 * fields: `Pass<PassCamera>` is assignable to `Pass<CameraFrame>`.
 */
export interface Pass<C extends PassCamera = PassCamera> extends DrawHooks<C> {
  readonly name: string;
  readonly slot: PassSlot;
  /** Uploads and (re)creation of pipelines / bind groups. Called every frame before any encode. */
  prepare?(ctx: FrameContext<C>): void;
  /**
   * Compute node (T406): the simulation, once per frame (not per view), one dispatch set per due
   * fixed step. Does its own uploads (the per-view `prepare` must not simulate).
   */
  simulate?(encoder: GPUCommandEncoder, sim: SimContext<C>): void;
  /**
   * Records the pass into `encoder` (render passes: `beginLoadPass`). Absent on a pass that only
   * simulates, or draws through its queue hook (`drawTransparent`).
   */
  encode?(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext<C>): void;
  /** After the host submitted the frame's encoder (map readbacks etc.). */
  afterSubmit?(): void;
  /** Releases GPU resources (host stop / device loss). */
  destroy?(): void;
}

export type PassPhase = 'prepare' | 'encode' | 'afterSubmit';

/** What `PassRegistry` knows about a pass that threw. */
export interface PassError {
  pass: string;
  phase: PassPhase;
  message: string;
  /** Times it threw (a prepare failure repeats per frame until the pass recovers). */
  count: number;
  /** True once the pass is skipped for good (an encode threw: the encoder may hold an open pass). */
  disabled: boolean;
}

export interface PassRegistryOptions {
  /** Called once per distinct (pass, phase, message): surface it (HUD). */
  onError?: (e: PassError) => void;
  log?: Pick<Console, 'warn'>;
}

/**
 * Ordered set of passes: by slot, then by registration order within a slot.
 *
 * `run` isolates the passes: one that throws in `prepare` is skipped for that frame (and retried
 * next frame), one that throws in `encode` is disabled (its half-recorded commands may have left
 * the encoder with an open pass, so it is never encoded again until `reset`). The other passes
 * still run, so the host can finish and submit the frame. Each failure is reported once (and
 * logged once, then every 1000th repeat) instead of every frame.
 */
export type PassRegistry<C extends PassCamera = PassCamera> = {
  readonly list: Pass<C>[];
  readonly errorMap: Map<string, PassError>;
  readonly reported: Set<string>;
  readonly opts: PassRegistryOptions;
};

export function createPassRegistry<C extends PassCamera = PassCamera>(
  opts: PassRegistryOptions = {},
): PassRegistry<C> {
  return { list: [], errorMap: new Map(), reported: new Set(), opts };
}

/** Passes that threw (latest error per pass). */
export function passRegistryErrors<C extends PassCamera>(r: PassRegistry<C>): readonly PassError[] {
  return [...r.errorMap.values()];
}

/** Forget a pass's failure and let it run again (e.g. after the host fixed its input). */
export function resetPass<C extends PassCamera>(r: PassRegistry<C>, name: string): void {
  r.errorMap.delete(name);
  for (const k of [...r.reported]) if (k.startsWith(`${name}\0`)) r.reported.delete(k);
}

function failPass<C extends PassCamera>(
  r: PassRegistry<C>,
  p: Pass<C>,
  phase: PassPhase,
  err: unknown,
): void {
  const message = err instanceof Error ? err.message : String(err);
  const prev = r.errorMap.get(p.name);
  const count = (prev?.count ?? 0) + 1;
  const e: PassError = { pass: p.name, phase, message, count, disabled: phase === 'encode' };
  // a later non-fatal failure must not re-enable a pass whose encode already failed
  if (!prev?.disabled || e.disabled) r.errorMap.set(p.name, e);
  const key = `${p.name}\0${phase}\0${message}`;
  const first = !r.reported.has(key);
  r.reported.add(key);
  if (first || count % 1000 === 0)
    (r.opts.log ?? console).warn(
      `[pass ${p.name}] ${phase} failed${e.disabled ? ' (disabled)' : ''}: ${message}` +
        (count > 1 ? ` (x${count})` : ''),
    );
  if (first) r.opts.onError?.(e);
}

export function addPass<C extends PassCamera>(r: PassRegistry<C>, p: Pass<C>): () => void {
  if (r.list.some((x) => x.name === p.name)) throw new Error(`duplicate pass ${p.name}`);
  r.list.push(p);
  return () => removePass(r, p.name);
}

export function removePass<C extends PassCamera>(r: PassRegistry<C>, name: string): void {
  const i = r.list.findIndex((x) => x.name === name);
  if (i >= 0) r.list.splice(i, 1)[0]!.destroy?.();
  resetPass(r, name);
}

export function getPass<C extends PassCamera>(
  r: PassRegistry<C>,
  name: string,
): Pass<C> | undefined {
  return r.list.find((x) => x.name === name);
}

export function orderedPasses<C extends PassCamera>(r: PassRegistry<C>): Pass<C>[] {
  const rank = (p: Pass<C>) => PASS_SLOTS.indexOf(p.slot);
  // Array.prototype.sort is stable: registration order is kept within a slot
  return [...r.list].sort((a, b) => rank(a) - rank(b));
}

/** prepare() all, then encode() all, in order. */
export function runPasses<C extends PassCamera>(
  r: PassRegistry<C>,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  ctx: FrameContext<C>,
): void {
  const passes = orderedPasses(r);
  const skipped = new Set<Pass<C>>();
  for (const p of passes) {
    if (r.errorMap.get(p.name)?.disabled) {
      skipped.add(p);
      continue;
    }
    try {
      p.prepare?.(ctx);
      const prev = r.errorMap.get(p.name);
      if (prev && !prev.disabled) r.errorMap.delete(p.name); // recovered
    } catch (err) {
      failPass(r, p, 'prepare', err);
      skipped.add(p);
    }
  }
  for (const p of passes) {
    if (skipped.has(p)) continue;
    try {
      p.encode?.(encoder, targets, ctx);
    } catch (err) {
      failPass(r, p, 'encode', err);
    }
  }
}

/** afterSubmit() all, in order (the host calls it right after queue.submit). */
export function afterSubmitPasses<C extends PassCamera>(r: PassRegistry<C>): void {
  for (const p of orderedPasses(r)) {
    try {
      p.afterSubmit?.();
    } catch (err) {
      failPass(r, p, 'afterSubmit', err);
    }
  }
}

export function destroyPassRegistry<C extends PassCamera>(r: PassRegistry<C>): void {
  for (const p of r.list) p.destroy?.();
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
