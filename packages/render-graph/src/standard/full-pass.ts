/**
 * The full fragment-shader pass (decision 0011 #8 b / #13 / #15; T409): the user's whole GLSL
 * fragment shader (template `fragmentFull`, `void main()`, VEDA / KodeLife style) as a
 * full-screen pass with the contract's inputs (fragment-contract.ts: Frame uniform, previous
 * frame, capture RGB / depth, the pass input `rrSceneTex`, a sampler, 16 params).
 *
 * Placement (`mode`): `scene` = before the post chain (reads and writes `scene`, linear HDR,
 * before bloom); `post` = after the tonemap (reads and writes `tonemapped`, display-linear, before
 * grade / encode). Both are registered; only the one matching the settings draws. `blend`:
 * `replace` overwrites the target with the shader's output, `add` adds it. `scale` is the pass's
 * own resolution scale (#13): the shader runs at round(render size * scale) and is upsampled
 * (bilinear) into the target.
 *
 * Dynamic resolution (T419b / T419R2): the view draws only into its active rect. The textures keep
 * their max size (target size x `scale`); the shader runs in the origin-anchored part of it
 * (`resolution` = round(active size x scale)) and reads the target in place (`rrSceneActive` =
 * the active rect; the template's `rrSceneLod` / `rrPrevLod` map UV 0..1 into the active part). A
 * step of the active size keeps the history: last frame's part is resampled into the new one.
 *
 * Per view the pass owns two textures: `cur` (the shader's output) and `prev` (its guarded copy
 * from the last frame: `rrPrevTex` next frame; ping-pong in effect). They go when the view
 * is removed or rests (`releaseView`) and, in every view, when the pass is switched off or moves to
 * the other place; the next frame that draws starts without a history. The guard (`finite3`, NaN /
 * Inf -> 0, clamp) sits between the shader and everything that reads it, so a NaN never feeds
 * back. No pipeline yet or the pass disabled = nothing is recorded; after a failed edit the last
 * good pipeline keeps drawing. Capture RGB / depth are 1x1 zero textures unless `capture()` gives
 * views (not wired to the host yet).
 */
import { timelineClockOf } from '@render-riff/gpu-pass';
import type { GraphPass } from '../pass';
import { scaleSize } from '../resources';
import {
  FRAGMENT_PARAMS,
  FRAME_FLOAT_COUNT,
  writeFrameUniform,
  type FrameInputs,
} from './fragment-contract';
import { POST_COMMON_WGSL } from './post-math';
import { activeSizeOf, setActiveViewport, type Size } from './active';
import { drawUserFragment, fragmentShared, type UserFragment } from './user-fragment';
import {
  DEFAULT_FULL_PASS_SETTINGS,
  FULL_PASS_PARAMS,
  type FullPassBlend,
  type FullPassMode,
  type FullPassSettings,
} from '@render-riff/features';

const FRAGMENT = 2;
const UNIFORM_COPY_DST = 0x0040 | 0x0008;
const TARGET_USAGE = 0x04 | 0x10 | 0x01; // TEXTURE_BINDING | RENDER_ATTACHMENT | COPY_SRC

export { DEFAULT_FULL_PASS_SETTINGS, type FullPassBlend, type FullPassMode, type FullPassSettings };

/** Guard (texel exact, same size) and upsampling composite of the pass's output. */
export const FULL_PASS_BLIT_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
@group(0) @binding(0) var tex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
// xy = active size of the draw's target (its viewport), zw = active size of \`tex\` (texels)
@group(0) @binding(2) var<uniform> sizes: vec4f;

@fragment
fn fsGuard(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let c = textureLoad(tex, vec2i(pos.xy), 0);
  return vec4f(finite3(c.rgb), clamp(select(c.a, 0.0, c.a != c.a), 0.0, 1.0));
}

@fragment
fn fsBlit(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  // UV 0..1 over the target's active rect -> the source's active rect, clamped to its texel
  // centres. Whole source: a / d is exactly 1 and the clamp equals clamp-to-edge (unchanged).
  let d = vec2f(textureDimensions(tex));
  let a = sizes.zw;
  let uv = clamp(pos.xy / sizes.xy * (a / d), 0.5 / d, max(a - vec2f(0.5), vec2f(0.5)) / d);
  let c = textureSampleLevel(tex, samp, uv, 0.0);
  return vec4f(finite3(c.rgb), clamp(c.a, 0.0, 1.0));
}
`;

export interface FullPassOptions {
  /** Pass name; the graph needs distinct names (`fullPass.scene`, `fullPass.post`). */
  name: string;
  queue?: string;
  /** Which placement this instance draws for. */
  mode: FullPassMode;
  /** Read as `rrSceneTex` and written back (`scene` or `tonemapped`). */
  target: string;
  settings: () => FullPassSettings;
  slot: UserFragment;
  inputs?: FrameInputs;
  /** Capture RGB / depth views for `rrCaptureTex` / `rrDepthTex`. */
  capture?: () => { rgb: GPUTextureView; depth: GPUTextureView } | null;
}

/** One of a view's two textures, with the bind groups that read it (made on first use). */
type Side = {
  texture: GPUTexture;
  view: GPUTextureView;
  /** By the sizes uniform they bind: `size` / `resize`. */
  groups: { size: GPUBindGroup | null; resize: GPUBindGroup | null };
};

interface ViewState {
  width: number;
  height: number;
  cur: Side;
  prev: Side;
  frame: GPUBuffer;
  size: GPUBuffer;
  /** T419R2: sizes of the history resample (a dynamic-resolution step). */
  resize: GPUBuffer;
  /** The shader size of the last frame (the part of `prev` that holds the history). */
  last: { width: number; height: number } | null;
}

export function createFullPass<V = unknown>(o: FullPassOptions): GraphPass<V> {
  const s = {
    device: null as GPUDevice | null,
    layout: null as GPUBindGroupLayout | null,
    module: null as GPUShaderModule | null,
    guard: null as GPURenderPipeline | null,
    blit: new Map<string, GPURenderPipeline>(),
    views: new Map<string, ViewState>(),
    frameData: new Float32Array(FRAME_FLOAT_COUNT),
    sizeData: new Float32Array(4),
    params: new Float64Array(FRAGMENT_PARAMS),
  };
  const dropView = (view: string) => {
    const v = s.views.get(view);
    if (!v) return;
    s.views.delete(view);
    v.cur.texture.destroy();
    v.prev.texture.destroy();
    v.frame.destroy();
    v.size.destroy();
    v.resize.destroy();
  };
  const dropViews = () => {
    for (const view of [...s.views.keys()]) dropView(view);
  };
  const reset = (device: GPUDevice | null) => {
    dropViews();
    s.device = device;
    s.layout = null;
    s.module = null;
    s.guard = null;
    s.blit.clear();
  };
  const layout = (device: GPUDevice) =>
    (s.layout ??= device.createBindGroupLayout({
      label: o.name,
      entries: [
        { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: FRAGMENT, buffer: { type: 'uniform' } },
      ],
    }));
  const pipeline = (device: GPUDevice, entry: 'fsGuard' | 'fsBlit', add: boolean) => {
    const key = `${entry}${add}`;
    const have = entry === 'fsGuard' ? s.guard : s.blit.get(key);
    if (have) return have;
    s.module ??= device.createShaderModule({ label: o.name, code: FULL_PASS_BLIT_WGSL });
    const p = device.createRenderPipeline({
      label: `${o.name} ${entry}`,
      layout: device.createPipelineLayout({ label: o.name, bindGroupLayouts: [layout(device)] }),
      vertex: { module: s.module, entryPoint: 'vs' },
      fragment: {
        module: s.module,
        entryPoint: entry,
        targets: [
          {
            format: 'rgba16float',
            ...(add
              ? {
                  blend: {
                    color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
                    alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
                  },
                }
              : {}),
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    } as GPURenderPipelineDescriptor);
    if (entry === 'fsGuard') s.guard = p;
    else s.blit.set(key, p);
    return p;
  };
  const viewState = (device: GPUDevice, view: string, w: number, h: number): ViewState => {
    const have = s.views.get(view);
    if (have && have.width === w && have.height === h) return have;
    dropView(view);
    const side = (label: string): Side => {
      const texture = device.createTexture({
        label: `${o.name} ${view} ${label}`,
        size: { width: w, height: h },
        format: 'rgba16float',
        usage: TARGET_USAGE,
      });
      return { texture, view: texture.createView(), groups: { size: null, resize: null } };
    };
    const next: ViewState = {
      width: w,
      height: h,
      cur: side('cur'),
      prev: side('prev'),
      frame: device.createBuffer({
        label: `${o.name} ${view} frame`,
        size: FRAME_FLOAT_COUNT * 4,
        usage: UNIFORM_COPY_DST,
      }),
      size: device.createBuffer({
        label: `${o.name} ${view} size`,
        size: 16,
        usage: UNIFORM_COPY_DST,
      }),
      resize: device.createBuffer({
        label: `${o.name} ${view} resize`,
        size: 16,
        usage: UNIFORM_COPY_DST,
      }),
      last: null,
    };
    s.views.set(view, next);
    return next;
  };
  const blitGroup = (device: GPUDevice, v: ViewState, from: Side, sizes: 'size' | 'resize') =>
    (from.groups[sizes] ??= device.createBindGroup({
      label: o.name,
      layout: layout(device),
      entries: [
        { binding: 0, resource: from.view },
        { binding: 1, resource: fragmentShared(device).sampler },
        { binding: 2, resource: { buffer: v[sizes] } },
      ],
    }));
  const writeSizes = (device: GPUDevice, buf: GPUBuffer, dst: Size, src: Size) => {
    s.sizeData[0] = dst.width;
    s.sizeData[1] = dst.height;
    s.sizeData[2] = src.width;
    s.sizeData[3] = src.height;
    device.queue.writeBuffer(buf, 0, s.sizeData as Float32Array<ArrayBuffer>);
  };
  const fullScreen = (
    encoder: GPUCommandEncoder,
    p: GPURenderPipeline,
    group: GPUBindGroup,
    target: GPUTextureView,
    load: GPULoadOp,
    label: string,
    viewport?: { width: number; height: number },
  ) => {
    const pass = encoder.beginRenderPass({
      label,
      colorAttachments: [{ view: target, loadOp: load, storeOp: 'store' }],
    });
    if (viewport) setActiveViewport(pass, viewport);
    pass.setPipeline(p);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
  };

  return {
    name: o.name,
    queue: o.queue ?? 'post',
    source: { wgsl: ['packages/render-graph/src/standard/full-pass.ts'] },
    user: true, // runs user code: the panic bypass skips it (decision 0011 #15)
    reads: [o.target],
    writes: [o.target],
    prepareFrame(_frame, device) {
      if (s.device !== device) reset(device);
      o.slot.swap();
      // off (or in the other place): no picture of before may fade in when it is on again
      const st = o.settings();
      if (!st.enabled || st.mode !== o.mode) dropViews();
    },
    encode(encoder, ctx) {
      const st = o.settings();
      if (!st.enabled || st.mode !== o.mode) return;
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const pipe = o.slot.current(device);
      if (!pipe) return;
      const target = ctx.resources.texture(o.target);
      // T419b / T419R2: the user shader runs at the active size (its resolution and vUv span it);
      // the textures stay at the max size so a dynamic-resolution step keeps the history
      const active = activeSizeOf(ctx.activeRect, ctx.renderSize, target);
      const full = active.width === target.width && active.height === target.height;
      const scale = Math.min(1, Math.max(0.05, st.scale));
      const { width, height } = scaleSize(active, scale);
      const v = viewState(device, ctx.view.name, ...sizeOf(scaleSize(target, scale)));
      const shader = { width, height };
      if (v.last && (v.last.width !== width || v.last.height !== height)) {
        // last frame's history (v.last in prev) stretched into the new size (in cur), then swapped
        writeSizes(device, v.resize, shader, v.last);
        fullScreen(
          encoder,
          pipeline(device, 'fsBlit', false),
          blitGroup(device, v, v.prev, 'resize'),
          v.cur.view,
          'clear',
          `${o.name} resample`,
          shader,
        );
        [v.cur, v.prev] = [v.prev, v.cur];
      }
      v.last = shader;

      for (let i = 0; i < FULL_PASS_PARAMS; i++) s.params[i] = st.params[i] ?? 0;
      device.queue.writeBuffer(
        v.frame,
        0,
        writeFrameUniform(s.frameData, {
          width,
          height,
          time: ctx.frame.time,
          dt: ctx.frame.dt,
          timeline: timelineClockOf(ctx.frame),
          params: s.params,
          sceneActive: full ? null : active,
          ...(o.inputs ? { inputs: o.inputs } : {}),
        }) as Float32Array<ArrayBuffer>,
      );
      const cap = o.capture?.() ?? null;

      // 1. the user shader (reads last frame's guarded output as rrPrevTex)
      drawUserFragment({
        device,
        encoder,
        label: `${o.name} shader`,
        pipeline: pipe,
        frame: v.frame,
        scene: target.mip(0),
        prev: v.prev.view,
        capture: cap?.rgb ?? null,
        depth: cap?.depth ?? null,
        target: v.cur.view,
        viewport: shader,
      });
      // 2. guard (NaN / Inf -> finite) into `prev`: next frame's feedback and the composite input
      fullScreen(
        encoder,
        pipeline(device, 'fsGuard', false),
        blitGroup(device, v, v.cur, 'size'),
        v.prev.view,
        'clear',
        `${o.name} guard`,
        shader,
      );
      // 3. composite into the target (replace / add), upsampling when scale < 1
      const add = st.blend === 'add';
      writeSizes(device, v.size, active, shader);
      fullScreen(
        encoder,
        pipeline(device, 'fsBlit', add),
        blitGroup(device, v, v.prev, 'size'),
        target.mip(0),
        add ? 'load' : 'clear',
        `${o.name} composite`,
        active,
      );
    },
    // between frames (`releaseGraphView`): what was submitted with the textures still completes
    releaseView: dropView,
    destroy() {
      reset(null);
    },
  };
}

const sizeOf = (z: Size): [number, number] => [z.width, z.height];
