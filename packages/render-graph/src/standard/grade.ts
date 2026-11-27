/**
 * The `grade` stage frame (decision 0011 #18, queue `post`, after tonemap): display-linear in,
 * display-linear out. For now a pass-through with the NaN / Inf guard after it (#15: user slots
 * are guarded on their output); T409 fills it with the GLSL `grade(color, uv)` slot and Recolor /
 * Blackout / Vignette / CA / LUT. Output is clamped to [0, 1] (the encode applies the OETF only).
 * Plain object + closures.
 */
import type { GraphPass } from '../pass';
import { POST_COMMON_WGSL } from './post-math';

const FRAGMENT = 2;

export const GRADE_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
@group(0) @binding(0) var src: texture_2d<f32>;

fn grade(c: vec3f, uv: vec2f) -> vec3f { return c; }

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let c = textureLoad(src, vec2i(pos.xy), 0).rgb;
  let uv = pos.xy / vec2f(textureDimensions(src));
  return vec4f(saturate(finite3(grade(c, uv))), 1.0);
}
`;

export interface GradePassOptions {
  name?: string;
  queue?: string;
  /** Display-linear source (the tonemap output). */
  source: string;
  /** Display-linear target (read by `encode`). */
  target: string;
}

export function createGradePass<V = unknown>(o: GradePassOptions): GraphPass<V> {
  const s = {
    device: null as GPUDevice | null,
    layout: null as GPUBindGroupLayout | null,
    module: null as GPUShaderModule | null,
    pipelines: new Map<GPUTextureFormat, GPURenderPipeline>(),
    groups: new WeakMap<GPUTexture, GPUBindGroup>(),
  };
  const reset = (device: GPUDevice | null) => {
    s.device = device;
    s.layout = null;
    s.module = null;
    s.pipelines.clear();
    s.groups = new WeakMap();
  };
  const layout = (device: GPUDevice) =>
    (s.layout ??= device.createBindGroupLayout({
      label: 'grade',
      entries: [
        { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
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
  return {
    name: o.name ?? 'grade',
    queue: o.queue ?? 'post',
    reads: [o.source],
    writes: [o.target],
    encode(encoder, ctx) {
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const src = ctx.resources.texture(o.source);
      const dst = ctx.resources.texture(o.target);
      let group = s.groups.get(src.texture);
      if (!group) {
        group = device.createBindGroup({
          label: 'grade',
          layout: layout(device),
          entries: [{ binding: 0, resource: src.mip(0) }],
        });
        s.groups.set(src.texture, group);
      }
      const pass = encoder.beginRenderPass({
        label: 'grade',
        colorAttachments: [{ view: dst.mip(0), loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(pipeline(device, dst.format));
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    },
    destroy() {
      reset(null);
    },
  };
}
