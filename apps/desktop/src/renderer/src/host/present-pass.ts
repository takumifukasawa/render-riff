/**
 * The final letterboxed, scaled blit of a view's render target into its canvas (decision 0011
 * #13): the canvas is cleared to black, the render target is drawn into the largest centred rect
 * of its aspect (render-resolution.ts `letterbox`). Same size = 1:1 with a nearest sampler (the
 * canvas gets the target's texels unchanged: `native` is pixel-identical to rendering straight
 * into the canvas); otherwise bilinear.
 *
 * A graph pass in the last queue (`hud` by default; the render host puts it in its own `present`
 * queue after `hud`, T405), blitting the sRGB `encoded` target. Plain object + closures (no class).
 *
 * T419c (dynamic resolution): a view with `activeScale` < 1 drew only the origin-anchored active
 * rect of its targets; present samples that rect (clamped to its texel centres: texels outside
 * hold an older, larger frame) into the same letterboxed canvas rect, bilinear. The letterbox keeps
 * the full source's aspect, so the picture does not jump while the scale moves.
 */
import {
  activeSizeOf,
  isFullRect,
  type ActiveRect,
  type GraphPass,
  type Size,
} from '@render-riff/render-graph';
import { letterbox, type Rect } from './render-resolution';

/** GPUShaderStage.FRAGMENT (spec value; no GPU globals at module scope). */
const FRAGMENT = 2;
/** GPUBufferUsage.UNIFORM | COPY_DST. */
const UNIFORM_COPY_DST = 0x40 | 0x08;

export type PresentPlan = {
  /** Canvas rect the source lands in (letterbox of the full source). */
  rect: Rect;
  /** 1:1 copy with the nearest sampler (same size, full rect). */
  exact: boolean;
  /** The part of the source texture to show (origin-anchored). */
  active: Size;
};

/** Where and how a source of `src` size with the view's `active` rect is presented into `dst`. */
export function presentPlan(
  src: Size,
  dst: Size,
  active: ActiveRect,
  renderSize: Size,
): PresentPlan {
  const rect = letterbox(src, dst);
  const full = isFullRect(active, renderSize);
  const a = full
    ? { width: src.width, height: src.height }
    : activeSizeOf(active, renderSize, { width: src.width, height: src.height });
  const exact = full && rect.width === src.width && rect.height === src.height;
  return { rect, exact, active: a };
}

export const PRESENT_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
// xy = the active size of src in texels (the whole texture when the view is at full scale)
@group(0) @binding(2) var<uniform> act: vec4f;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  // one triangle covering the viewport; uv (0,0) = top-left
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VsOut;
  o.pos = vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  o.uv = p;
  return o;
}

@fragment
fn fs(v: VsOut) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(src));
  let size = act.xy;
  let uv = clamp(v.uv * size, vec2f(0.5), max(size - vec2f(0.5), vec2f(0.5))) / dims;
  return textureSampleLevel(src, samp, uv, 0.0);
}
`;

export interface PresentPassOptions {
  name?: string;
  /** Graph texture to show (the view's render target). */
  source: string;
  /** External graph texture = the canvas texture of the view. */
  target: string;
  queue?: string;
}

export function createPresentPass<V = unknown>(o: PresentPassOptions): GraphPass<V> {
  const s = {
    device: null as GPUDevice | null,
    module: null as GPUShaderModule | null,
    layout: null as GPUBindGroupLayout | null,
    pipelineLayout: null as GPUPipelineLayout | null,
    pipelines: new Map<GPUTextureFormat, GPURenderPipeline>(),
    linear: null as GPUSampler | null,
    nearest: null as GPUSampler | null,
    acts: new Map<string, GPUBuffer>(),
    groups: new WeakMap<GPUTexture, Map<string, GPUBindGroup>>(),
  };
  const reset = (device: GPUDevice | null) => {
    s.device = device;
    s.module = null;
    s.layout = null;
    s.pipelineLayout = null;
    s.pipelines.clear();
    s.linear = null;
    s.nearest = null;
    for (const b of s.acts.values()) b.destroy();
    s.acts.clear();
    s.groups = new WeakMap();
  };
  // One explicit layout: bind groups are shared by the pipelines of every canvas format.
  const bindGroupLayout = (device: GPUDevice): GPUBindGroupLayout =>
    (s.layout ??= device.createBindGroupLayout({
      label: 'present',
      entries: [
        { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: FRAGMENT, buffer: { type: 'uniform' } },
      ],
    }));
  const pipeline = (device: GPUDevice, format: GPUTextureFormat): GPURenderPipeline => {
    let p = s.pipelines.get(format);
    if (p) return p;
    s.module ??= device.createShaderModule({ label: 'present', code: PRESENT_WGSL });
    s.pipelineLayout ??= device.createPipelineLayout({
      label: 'present',
      bindGroupLayouts: [bindGroupLayout(device)],
    });
    p = device.createRenderPipeline({
      label: `present ${format}`,
      layout: s.pipelineLayout,
      vertex: { module: s.module, entryPoint: 'vs' },
      fragment: { module: s.module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    s.pipelines.set(format, p);
    return p;
  };
  return {
    name: o.name ?? 'present',
    queue: o.queue ?? 'hud',
    source: { wgsl: ['apps/desktop/src/renderer/src/host/present-pass.ts'] },
    reads: [o.source],
    writes: [o.target],
    encode(encoder, ctx) {
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const src = ctx.resources.texture(o.source);
      const dst = ctx.resources.texture(o.target);
      const { rect, exact, active } = presentPlan(src, dst, ctx.activeRect, ctx.renderSize);
      const pipe = pipeline(device, dst.format);
      s.nearest ??= device.createSampler({ label: 'present nearest' });
      s.linear ??= device.createSampler({
        label: 'present linear',
        magFilter: 'linear',
        minFilter: 'linear',
      });
      // one uniform per view (views of a frame share the queue: no overwrite before the submit)
      let act = s.acts.get(ctx.view.name);
      if (!act) {
        act = device.createBuffer({ label: 'present active', size: 16, usage: UNIFORM_COPY_DST });
        s.acts.set(ctx.view.name, act);
      }
      device.queue.writeBuffer(act, 0, new Float32Array([active.width, active.height, 0, 0]));
      const kind = exact ? 'nearest' : 'linear';
      let groups = s.groups.get(src.texture);
      if (!groups) s.groups.set(src.texture, (groups = new Map()));
      const key = `${kind} ${ctx.view.name}`;
      let group = groups.get(key);
      if (!group) {
        group = device.createBindGroup({
          label: `present ${kind}`,
          layout: bindGroupLayout(device),
          entries: [
            { binding: 0, resource: src.mip(0) },
            { binding: 1, resource: exact ? s.nearest : s.linear },
            { binding: 2, resource: { buffer: act } },
          ],
        });
        groups.set(key, group);
      }
      const pass = encoder.beginRenderPass({
        label: 'present',
        colorAttachments: [
          {
            view: dst.mip(0),
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
      pass.setPipeline(pipe);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    },
    destroy() {
      reset(null);
    },
  };
}
