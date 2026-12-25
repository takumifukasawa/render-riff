/**
 * The `grade` stage (decision 0011 #8 / #15 / #18; T409, queue `post`, after tonemap): display-linear
 * in, display-linear out, as two passes:
 *
 * 1. `grade`: the built-in operations (CA, Recolor, LUT, Vignette, Blackout; grade-math.ts) from
 *    the stage's params, `source` -> `builtin`.
 * 2. `gradeUser`: the user's `vec3 grade(vec3 color, vec2 uv)` slot (template `fragmentGrade`:
 *    the template owns the texture read, calls the slot in uniform control flow and guards NaN /
 *    Inf), `builtin` -> `target`. Until a slot was applied (and while the default identity text is
 *    live) it is a plain copy. The last good slot keeps drawing when an edit fails.
 *
 * The user slot's output is not clamped to 1 (the encode's unorm store clamps what is shown).
 * Plain object + closures.
 */
import { ACTIVE_UV_WGSL, isFullRect, setActiveViewport } from './active';
import type { GraphPass } from '../pass';
import { SRGB_WGSL, timelineClockOf } from '@render-riff/gpu-pass';
import {
  FRAGMENT_PARAMS,
  FRAME_FLOAT_COUNT,
  writeFrameUniform,
  type FrameInputs,
} from './fragment-contract';
import {
  GRADE_BUILTIN_BODY_WGSL,
  gradeUniform,
  GRADE_UNIFORM_FLOATS,
  type GradeSettings,
} from './grade-math';
import { identityLut, lutHalfRgba, type CubeLut } from './lut';
import { POST_COMMON_WGSL } from './post-math';
import { drawUserFragment, fragmentShared, type UserFragment } from './user-fragment';

const FRAGMENT = 2;
const UNIFORM_COPY_DST = 0x0040 | 0x0008;
const TEX_BINDING_COPY_DST = 0x04 | 0x02;

export const GRADE_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
${SRGB_WGSL}
${ACTIVE_UV_WGSL}
${GRADE_BUILTIN_BODY_WGSL}
`;

/** Identity fallback of the user slot: the contract's `rrSceneTex`, texel exact. */
const IDENTITY_FRAGMENT_WGSL = /* wgsl */ `
@group(0) @binding(5) var rrSceneTex: texture_2d<f32>;
@fragment
fn main(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> {
  return textureLoad(rrSceneTex, vec2<i32>(p.xy), 0);
}
`;

/** The loaded `.cube` table (null = none: strength 0 keeps the sample off). */
export interface LutHolder {
  lut: CubeLut | null;
  /** Bumped on every change. */
  version: number;
}

export const createLutHolder = (): LutHolder => ({ lut: null, version: 0 });

export function setLut(h: LutHolder, lut: CubeLut | null): void {
  h.lut = lut;
  h.version++;
}

export interface GradePassOptions {
  name?: string;
  queue?: string;
  /** Display-linear source (the tonemap output). */
  source: string;
  /** Output of the built-in operations (input of the user slot). */
  builtin: string;
  /** Display-linear target (read by `encode`). */
  target: string;
  settings: () => GradeSettings;
  lut: LutHolder;
  slot: UserFragment;
  inputs?: FrameInputs;
}

type GradeView = {
  ubo: GPUBuffer;
  src: GPUTextureView | null;
  lut: GPUTextureView | null;
  group: GPUBindGroup | null;
};

export function createGradePasses<V = unknown>(o: GradePassOptions): GraphPass<V>[] {
  const s = {
    device: null as GPUDevice | null,
    layout: null as GPUBindGroupLayout | null,
    module: null as GPUShaderModule | null,
    pipelines: new Map<GPUTextureFormat, GPURenderPipeline>(),
    /**
     * Per view: its uniform block (T419R: the active size differs per view) and the bind group of
     * the source and LUT it was made for.
     */
    views: new Map<string, GradeView>(),
    lutTex: null as GPUTexture | null,
    lutView: null as GPUTextureView | null,
    lutVersion: -1,
    uniform: new Float32Array(GRADE_UNIFORM_FLOATS),
    /** The user slot's Frame uniform per view (T419R2: resolution / rrSceneActive per view). */
    frames: new Map<string, GPUBuffer>(),
    frameData: new Float32Array(FRAME_FLOAT_COUNT),
    params: new Float64Array(FRAGMENT_PARAMS),
    identity: null as GPURenderPipeline | null,
  };
  const reset = (device: GPUDevice | null) => {
    for (const v of s.views.values()) v.ubo.destroy();
    s.lutTex?.destroy();
    for (const b of s.frames.values()) b.destroy();
    s.device = device;
    s.layout = null;
    s.module = null;
    s.pipelines.clear();
    s.views.clear();
    s.lutTex = null;
    s.lutView = null;
    s.lutVersion = -1;
    s.frames.clear();
    s.identity = null;
  };
  const layout = (device: GPUDevice) =>
    (s.layout ??= device.createBindGroupLayout({
      label: 'grade',
      entries: [
        { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: FRAGMENT, sampler: { type: 'filtering' } },
        {
          binding: 2,
          visibility: FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '3d' },
        },
        { binding: 3, visibility: FRAGMENT, buffer: { type: 'uniform' } },
      ],
    }));
  const pipeline = (device: GPUDevice, format: GPUTextureFormat) => {
    let p = s.pipelines.get(format);
    if (p) return p;
    s.module ??= device.createShaderModule({ label: 'grade', code: GRADE_WGSL });
    p = device.createRenderPipeline({
      label: `grade ${format}`,
      layout: device.createPipelineLayout({ label: 'grade', bindGroupLayouts: [layout(device)] }),
      vertex: { module: s.module, entryPoint: 'vs' },
      fragment: { module: s.module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    s.pipelines.set(format, p);
    return p;
  };
  /** (Re)upload the LUT when it changed; the identity 2^3 table stands in while none is loaded. */
  const lutView = (device: GPUDevice) => {
    if (s.lutView && s.lutVersion === o.lut.version) return s.lutView;
    s.lutTex?.destroy();
    const lut = o.lut.lut ?? identityLut(2);
    s.lutTex = device.createTexture({
      label: 'grade lut',
      size: { width: lut.size, height: lut.size, depthOrArrayLayers: lut.size },
      dimension: '3d',
      format: 'rgba16float',
      usage: TEX_BINDING_COPY_DST,
    });
    device.queue.writeTexture(
      { texture: s.lutTex },
      lutHalfRgba(lut),
      { bytesPerRow: lut.size * 8, rowsPerImage: lut.size },
      { width: lut.size, height: lut.size, depthOrArrayLayers: lut.size },
    );
    s.lutView = s.lutTex.createView({ dimension: '3d' });
    s.lutVersion = o.lut.version;
    return s.lutView;
  };
  const viewOf = (device: GPUDevice, view: string): GradeView => {
    let v = s.views.get(view);
    if (!v) {
      const ubo = device.createBuffer({
        label: 'grade',
        size: GRADE_UNIFORM_FLOATS * 4,
        usage: UNIFORM_COPY_DST,
      });
      s.views.set(view, (v = { ubo, src: null, lut: null, group: null }));
    }
    return v;
  };
  const identity = (device: GPUDevice) => {
    if (s.identity) return s.identity;
    const sh = fragmentShared(device);
    const module = device.createShaderModule({
      label: 'grade identity',
      code: IDENTITY_FRAGMENT_WGSL,
    });
    s.identity = device.createRenderPipeline({
      label: 'grade identity',
      layout: sh.pipelineLayout,
      vertex: { module: sh.vertex, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'main', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });
    return s.identity;
  };

  const builtin: GraphPass<V> = {
    name: o.name ?? 'grade',
    queue: o.queue ?? 'post',
    source: { wgsl: ['packages/render-graph/src/standard/grade.ts'] },
    reads: [o.source],
    writes: [o.builtin],
    prepare(ctx) {
      const device = ctx.device;
      if (s.device !== device) reset(device);
      device.queue.writeBuffer(
        viewOf(device, ctx.view.name).ubo,
        0,
        gradeUniform(
          o.settings(),
          o.lut.lut !== null,
          s.uniform,
          ctx.activeRect,
        ) as Float32Array<ArrayBuffer>,
      );
    },
    encode(encoder, ctx) {
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const src = ctx.resources.texture(o.source);
      const dst = ctx.resources.texture(o.builtin);
      const v = viewOf(device, ctx.view.name);
      const lut = lutView(device);
      if (!v.group || v.src !== src.mip(0) || v.lut !== lut) {
        v.src = src.mip(0);
        v.lut = lut;
        v.group = device.createBindGroup({
          label: 'grade',
          layout: layout(device),
          entries: [
            { binding: 0, resource: v.src },
            { binding: 1, resource: fragmentShared(device).sampler },
            { binding: 2, resource: lut },
            { binding: 3, resource: { buffer: v.ubo } },
          ],
        });
      }
      const pass = encoder.beginRenderPass({
        label: 'grade',
        colorAttachments: [{ view: dst.mip(0), loadOp: 'clear', storeOp: 'store' }],
      });
      setActiveViewport(pass, ctx.activeRect);
      pass.setPipeline(pipeline(device, dst.format));
      pass.setBindGroup(0, v.group);
      pass.draw(3);
      pass.end();
    },
    releaseView(view) {
      s.views.get(view)?.ubo.destroy();
      s.views.delete(view);
    },
    destroy() {
      reset(null);
    },
  };

  const user: GraphPass<V> = {
    name: `${o.name ?? 'grade'}User`,
    queue: o.queue ?? 'post',
    source: { wgsl: ['packages/render-graph/src/standard/grade.ts'] },
    user: true, // runs user code: the panic bypass skips it (decision 0011 #15)
    reads: [o.builtin],
    writes: [o.target],
    prepareFrame() {
      o.slot.swap();
    },
    encode(encoder, ctx) {
      const device = ctx.device;
      const src = ctx.resources.texture(o.builtin);
      const dst = ctx.resources.texture(o.target);
      let frame = s.frames.get(ctx.view.name);
      if (!frame) {
        frame = device.createBuffer({
          label: `gradeUser frame ${ctx.view.name}`,
          size: FRAME_FLOAT_COUNT * 4,
          usage: UNIFORM_COPY_DST,
        });
        s.frames.set(ctx.view.name, frame);
      }
      const { user } = o.settings();
      for (let i = 0; i < FRAGMENT_PARAMS; i++) s.params[i] = user[i] ?? 0;
      device.queue.writeBuffer(
        frame,
        0,
        writeFrameUniform(s.frameData, {
          // T419b: the user shader sees the active size as its resolution
          width: ctx.activeRect.width,
          height: ctx.activeRect.height,
          time: ctx.frame.time,
          dt: ctx.frame.dt,
          timeline: timelineClockOf(ctx.frame),
          params: s.params,
          // T419R2: rrSceneLod(uv) maps into the active rect of the full-size input
          sceneActive: isFullRect(ctx.activeRect, src) ? null : ctx.activeRect,
          ...(o.inputs ? { inputs: o.inputs } : {}),
        }) as Float32Array<ArrayBuffer>,
      );
      drawUserFragment({
        device,
        encoder,
        label: 'gradeUser',
        pipeline: o.slot.current(device) ?? identity(device),
        frame,
        scene: src.mip(0),
        target: dst.mip(0),
        viewport: ctx.activeRect,
      });
    },
    releaseView(view) {
      s.frames.get(view)?.destroy();
      s.frames.delete(view);
    },
    destroy() {
      o.slot.dispose();
    },
  };
  return [builtin, user];
}
