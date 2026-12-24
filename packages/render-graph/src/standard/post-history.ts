/**
 * `prev` of the user post passes (G5P1b): what a pass wrote last frame, one rgba16float texture of
 * the render size per pass and view. The owner of the passes holds a `PostHistories` outside the
 * graph, so moving a pass, turning it off and on, a new pipeline and even re-creating the
 * `GraphPass` keep it; `removePostHistory` / `disposePostHistories` free it. A texture is allocated
 * when a view first draws the pass.
 *
 * A history continues only from the view's previous frame. The pass sees its own input as `prev`
 * (the history restarts) on its first frame, after a render-size change, and when it did not draw
 * in the view's previous frame (disabled, failed, no pipeline, panic bypass), when a pass threw in
 * that frame (its commands may have been dropped), or when the view itself paused for more than
 * `POST_HISTORY_MAX_GAP` host frames. So an old picture never comes back. A device loss drops all.
 *
 * A dynamic-resolution step stretches the history from the old active rect into the new one.
 * NaN / Inf never get in: the write goes through a guard (NaN -> 0, +-Inf and anything beyond ->
 * +-POST_MAX, alpha 0..1; finite negative values stay).
 */
import type { PassContext } from '../pass';
import { setActiveViewport, type Size } from './active';
import { USER_FRAGMENT_FORMAT, fragmentShared } from './user-fragment';
import { POST_COMMON_WGSL } from './post-math';

const FRAGMENT = 2;
const UNIFORM_COPY_DST = 0x0040 | 0x0008;
const HISTORY_USAGE = 0x04 | 0x10 | 0x01; // TEXTURE_BINDING | RENDER_ATTACHMENT | COPY_SRC
const BYTES_PER_TEXEL = 8; // rgba16float

/** Most post passes that may read `prev` (memory: about 16.6 MB per pass and view at 1080p). */
export const POST_HISTORY_MAX_PASSES = 4;
/** Host frames a view may leave out (a reduced-rate view) before its histories restart. */
export const POST_HISTORY_MAX_GAP = 8;

export const POST_HISTORY_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
@group(0) @binding(0) var tex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
// xy = the new active size (the viewport), zw = the old one (texels of \`tex\`)
@group(0) @binding(2) var<uniform> sizes: vec4f;

@fragment
fn fsGuard(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let c = textureLoad(tex, vec2i(pos.xy), 0);
  let a = finite3(vec3f(c.a)).x;
  return vec4f(finite3(c.rgb) - finite3(-c.rgb), min(a, 1.0));
}

@fragment
fn fsResample(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = pos.xy / sizes.xy * sizes.zw;
  let uv = clamp(px, vec2f(0.5), max(sizes.zw - vec2f(0.5), vec2f(0.5)));
  return textureSampleLevel(tex, samp, uv / vec2f(textureDimensions(tex)), 0.0);
}
`;

type HistoryView = {
  texture: GPUTexture;
  view: GPUTextureView;
  /** Uniform of the resample (made on the first dynamic-resolution step). */
  sizes: GPUBuffer | null;
  /** The last frame that wrote the texture. */
  last: { run: number; frameIndex: number; width: number; height: number };
};

/** The history of one pass (`addPostHistory`); give it to `createUserPostPass`. */
export type PostHistory = {
  readonly id: string;
  readonly owner: PostHistories;
  readonly views: Map<string, HistoryView>;
};

export type PostHistories = {
  readonly passes: Map<string, PostHistory>;
  /** The device of the textures. */
  device: GPUDevice | null;
};

export function createPostHistories(): PostHistories {
  return { passes: new Map(), device: null };
}

/**
 * The history of pass `id` (the one it already has, if any). Throws when `POST_HISTORY_MAX_PASSES`
 * other passes have one, disabled ones included. Allocates nothing.
 */
export function addPostHistory(h: PostHistories, id: string): PostHistory {
  const have = h.passes.get(id);
  if (have) return have;
  if (h.passes.size >= POST_HISTORY_MAX_PASSES)
    throw new Error(
      `post pass ${id}: at most ${POST_HISTORY_MAX_PASSES} post passes can read "prev" (already: ${[...h.passes.keys()].join(', ')}); remove "prev" from the reads of one of them`,
    );
  const history: PostHistory = { id, owner: h, views: new Map() };
  h.passes.set(id, history);
  return history;
}

function dropView(p: PostHistory, view: string): void {
  const v = p.views.get(view);
  if (!v) return;
  p.views.delete(view);
  v.texture.destroy();
  v.sizes?.destroy();
}

/** Free one view's texture (the graph does it for a released view through the pass). */
export function releasePostHistoryView(p: PostHistory, view: string): void {
  dropView(p, view);
}

function dropViews(p: PostHistory): void {
  for (const name of [...p.views.keys()]) dropView(p, name);
}

/** Free a pass's history and its place in the limit. A pass still drawing sees its input. */
export function removePostHistory(h: PostHistories, id: string): void {
  const p = h.passes.get(id);
  if (!p) return;
  h.passes.delete(id);
  dropViews(p);
}

export function disposePostHistories(h: PostHistories): void {
  for (const id of [...h.passes.keys()]) removePostHistory(h, id);
  h.device = null;
}

/** Bytes of the textures held now (the graph's resource list does not include them). */
export function postHistoryBytes(h: PostHistories): number {
  let n = 0;
  for (const p of h.passes.values())
    for (const v of p.views.values()) n += v.texture.width * v.texture.height * BYTES_PER_TEXEL;
  return n;
}

type Blit = {
  layout: GPUBindGroupLayout;
  guard: GPURenderPipeline;
  resample: GPURenderPipeline;
  /** Bound where the entry point does not read the sizes. */
  noSizes: GPUBuffer;
};
const blits = new WeakMap<GPUDevice, Blit>();
const preparing = new WeakMap<GPUDevice, Promise<void>>();

/** Everything of a `Blit` but the pipelines. */
function blitParts(device: GPUDevice) {
  const label = 'post history';
  const layout = device.createBindGroupLayout({
    label,
    entries: [
      { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
  const module = device.createShaderModule({ label, code: POST_HISTORY_WGSL });
  const pipelineLayout = device.createPipelineLayout({ label, bindGroupLayouts: [layout] });
  const pipeline = (entryPoint: string): GPURenderPipelineDescriptor => ({
    label: `${label} ${entryPoint}`,
    layout: pipelineLayout,
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint, targets: [{ format: USER_FRAGMENT_FORMAT }] },
    primitive: { topology: 'triangle-list' },
  });
  return {
    guard: pipeline('fsGuard'),
    resample: pipeline('fsResample'),
    rest: {
      layout,
      noSizes: device.createBuffer({ label, size: 16, usage: UNIFORM_COPY_DST }),
    },
  };
}

function blitOf(device: GPUDevice): Blit {
  let b = blits.get(device);
  if (b) return b;
  const p = blitParts(device);
  const guard = device.createRenderPipeline(p.guard);
  b = { ...p.rest, guard, resample: device.createRenderPipeline(p.resample) };
  blits.set(device, b);
  return b;
}

/**
 * Build the pipelines every history uses off the frame path. Wait for it before the first pass that
 * reads `prev` draws on `device`; without it they are created inside that frame.
 */
export function preparePostHistory(device: GPUDevice): Promise<void> {
  if (blits.has(device)) return Promise.resolve();
  let run = preparing.get(device);
  if (!run) {
    const make = async () => {
      const p = blitParts(device);
      const [guard, resample] = await Promise.all([
        device.createRenderPipelineAsync(p.guard),
        device.createRenderPipelineAsync(p.resample),
      ]);
      if (!blits.has(device)) blits.set(device, { ...p.rest, guard, resample });
    };
    run = make().finally(() => preparing.delete(device));
    preparing.set(device, run);
  }
  return run;
}

function blit(
  f: PostHistoryFrame,
  o: {
    label: string;
    pipeline: GPURenderPipeline;
    from: GPUTextureView;
    to: GPUTextureView;
    sizes?: GPUBuffer;
  },
): void {
  const { device } = f.ctx;
  const b = blitOf(device);
  const group = device.createBindGroup({
    label: o.label,
    layout: b.layout,
    entries: [
      { binding: 0, resource: o.from },
      { binding: 1, resource: fragmentShared(device).sampler },
      { binding: 2, resource: { buffer: o.sizes ?? b.noSizes } },
    ],
  });
  const pass = f.encoder.beginRenderPass({
    label: o.label,
    colorAttachments: [{ view: o.to, loadOp: 'clear', storeOp: 'store' }],
  });
  setActiveViewport(pass, f.active);
  pass.setPipeline(o.pipeline);
  pass.setBindGroup(0, group);
  pass.draw(3);
  pass.end();
}

/** One view's draw of a pass, for `beginPostHistory` / `endPostHistory`. */
export type PostHistoryFrame = {
  encoder: GPUCommandEncoder;
  ctx: Pick<PassContext, 'device' | 'view' | 'viewRun' | 'frame'>;
  /** Pass name (labels). */
  name: string;
  active: Size;
  /** Size of the pass's textures (the render size). */
  size: Size;
  /** The pass's input. */
  input: GPUTextureView;
  /** The view's `post.scratch`: the pass's output; also the resample's intermediate. */
  scratch: GPUTextureView;
};

const continues = (v: HistoryView, f: PostHistoryFrame) =>
  v.last.run + 1 === f.ctx.viewRun &&
  f.ctx.frame.frameIndex - v.last.frameIndex <= POST_HISTORY_MAX_GAP;

/** Before the pass draws: the texture to bind as `prev`. */
export function beginPostHistory(p: PostHistory, f: PostHistoryFrame): GPUTextureView {
  const h = p.owner;
  if (h.device !== f.ctx.device) {
    for (const x of h.passes.values()) dropViews(x);
    h.device = f.ctx.device;
  }
  const name = f.ctx.view.name;
  const v = p.views.get(name);
  if (!v) return f.input;
  if (v.texture.width !== f.size.width || v.texture.height !== f.size.height) {
    dropView(p, name);
    return f.input;
  }
  if (!continues(v, f)) return f.input;
  const { width, height } = v.last;
  if (width !== f.active.width || height !== f.active.height) {
    const { device } = f.ctx;
    v.sizes ??= device.createBuffer({
      label: `${f.name} history sizes ${name}`,
      size: 16,
      usage: UNIFORM_COPY_DST,
    });
    device.queue.writeBuffer(
      v.sizes,
      0,
      new Float32Array([f.active.width, f.active.height, width, height]),
    );
    const { resample, guard } = blitOf(device);
    const label = `${f.name} history resample`;
    blit(f, { label, pipeline: resample, from: v.view, to: f.scratch, sizes: v.sizes });
    blit(f, { label, pipeline: guard, from: f.scratch, to: v.view });
  }
  return v.view;
}

/** After the pass drew into `scratch`: keep it for the next frame. */
export function endPostHistory(p: PostHistory, f: PostHistoryFrame): void {
  if (p.owner.passes.get(p.id) !== p) return; // removed by its owner
  const { device, view, viewRun: run, frame } = f.ctx;
  let v = p.views.get(view.name);
  if (!v) {
    const texture = device.createTexture({
      label: `${f.name} history ${view.name}`,
      size: { width: f.size.width, height: f.size.height },
      format: USER_FRAGMENT_FORMAT,
      usage: HISTORY_USAGE,
    });
    v = {
      texture,
      view: texture.createView(),
      sizes: null,
      last: { run: 0, frameIndex: 0, width: 0, height: 0 },
    };
    p.views.set(view.name, v);
  }
  blit(f, {
    label: `${f.name} history`,
    pipeline: blitOf(device).guard,
    from: f.scratch,
    to: v.view,
  });
  v.last = {
    run,
    frameIndex: frame.frameIndex,
    width: f.active.width,
    height: f.active.height,
  };
}
