/**
 * The ONE linear -> sRGB encode of a view (decision 0011 #9, queue `encode`, T405): reads the
 * display-linear post output (`graded`, rgba16float, already in [0, 1] and NaN-guarded by the
 * grade stage, T407) and applies only the hand-written sRGB OETF (gpu-pass `SRGB_WGSL`,
 * IEC 61966-2-1) into a display-referred target of
 * the canvas format (`encoded`, same render size). The canvas stays `colorSpace: 'srgb'`, a
 * non-`-srgb` format: the shader does the encoding, not the hardware. Depth-less HUD passes
 * (queue `hud`) draw into `encoded` afterwards; `present` letterboxes it into the canvas.
 *
 * Same size in and out: a texel-exact `textureLoad`, no sampler. Alpha is written as 1 (the
 * canvas is opaque). Plain object + closures (no class).
 *
 * T419c: at a dynamic-resolution scale below 1 only the view's active rect is encoded (viewport +
 * scissor; the loads stay texel-exact, both targets share the render size).
 */
import { activeSizeOf, isFullRect, type GraphPass } from '@render-riff/render-graph';
import { setActiveViewport } from '@render-riff/render-graph/standard';
import { SRGB_WGSL } from '@render-riff/gpu-pass';

/** GPUShaderStage.FRAGMENT (spec value; no GPU globals at module scope). */
const FRAGMENT = 2;

export const ENCODE_WGSL = /* wgsl */ `
${SRGB_WGSL}
@group(0) @binding(0) var src: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  // display-linear [0, 1] from the post chain (tonemap + grade guard): the OETF only
  return vec4f(linearToSrgb(textureLoad(src, vec2i(pos.xy), 0).rgb), 1.0);
}
`;

export interface EncodePassOptions {
  name?: string;
  /** Display-linear source (`graded`). */
  source: string;
  /** Display-referred target of the canvas format (`encoded`). */
  target: string;
  queue?: string;
}

export function createEncodePass<V = unknown>(o: EncodePassOptions): GraphPass<V> {
  const s = {
    device: null as GPUDevice | null,
    module: null as GPUShaderModule | null,
    layout: null as GPUBindGroupLayout | null,
    pipelineLayout: null as GPUPipelineLayout | null,
    pipelines: new Map<GPUTextureFormat, GPURenderPipeline>(),
    groups: new WeakMap<GPUTexture, GPUBindGroup>(),
  };
  const reset = (device: GPUDevice | null) => {
    s.device = device;
    s.module = null;
    s.layout = null;
    s.pipelineLayout = null;
    s.pipelines.clear();
    s.groups = new WeakMap();
  };
  const bindGroupLayout = (device: GPUDevice): GPUBindGroupLayout =>
    (s.layout ??= device.createBindGroupLayout({
      label: 'encode',
      entries: [
        { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      ],
    }));
  const pipeline = (device: GPUDevice, format: GPUTextureFormat): GPURenderPipeline => {
    let p = s.pipelines.get(format);
    if (p) return p;
    s.module ??= device.createShaderModule({ label: 'encode', code: ENCODE_WGSL });
    s.pipelineLayout ??= device.createPipelineLayout({
      label: 'encode',
      bindGroupLayouts: [bindGroupLayout(device)],
    });
    p = device.createRenderPipeline({
      label: `encode ${format}`,
      layout: s.pipelineLayout,
      vertex: { module: s.module, entryPoint: 'vs' },
      fragment: { module: s.module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    s.pipelines.set(format, p);
    return p;
  };
  return {
    name: o.name ?? 'encode',
    queue: o.queue ?? 'encode',
    source: { wgsl: ['apps/desktop/src/renderer/src/host/encode-pass.ts'] },
    reads: [o.source],
    writes: [o.target],
    encode(encoder, ctx) {
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const src = ctx.resources.texture(o.source);
      const dst = ctx.resources.texture(o.target);
      const pipe = pipeline(device, dst.format);
      let group = s.groups.get(src.texture);
      if (!group) {
        group = device.createBindGroup({
          label: 'encode',
          layout: bindGroupLayout(device),
          entries: [{ binding: 0, resource: src.mip(0) }],
        });
        s.groups.set(src.texture, group);
      }
      const pass = encoder.beginRenderPass({
        label: 'encode',
        colorAttachments: [{ view: dst.mip(0), loadOp: 'clear', storeOp: 'store' }],
      });
      if (!isFullRect(ctx.activeRect, ctx.renderSize))
        setActiveViewport(pass, activeSizeOf(ctx.activeRect, ctx.renderSize, dst));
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
