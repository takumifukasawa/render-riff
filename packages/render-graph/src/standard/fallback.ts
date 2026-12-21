/**
 * The post chain's fallback blit (decision 0011 #15, T410), queue `post`, LAST in the chain.
 *
 * Active (`active()` true) when a pass of the chain was disabled after an encode throw, or while
 * the panic `bypass` is on: it then writes `target` (`graded`) from `source` (`scene`) with a fixed
 * pass-through (NaN / Inf guard + clamp to [0, 1], no tonemap, no bloom), so `encode` and `present`
 * still show the plain scene instead of black. Inactive: records nothing, so the chain's own
 * `graded` stays. The WGSL is fixed (nothing to compile from user input) and only reads `source`.
 * Plain object + closures.
 */
import { setActiveViewport } from './active';
import type { GraphPass } from '../pass';
import { POST_COMMON_WGSL } from './post-math';

const FRAGMENT = 2;

export const FALLBACK_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
@group(0) @binding(0) var src: texture_2d<f32>;

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let c = textureLoad(src, vec2i(pos.xy), 0).rgb;
  return vec4f(saturate(finite3(c)), 1.0);
}
`;

export interface FallbackPassOptions {
  name?: string;
  queue?: string;
  /** Scene-linear source (`scene`). */
  source: string;
  /** Display-linear target (read by `encode`). */
  target: string;
  /** Read every frame, per view. */
  active: () => boolean;
}

export function createFallbackPass<V = unknown>(o: FallbackPassOptions): GraphPass<V> {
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
      label: 'post-fallback',
      entries: [
        { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      ],
    }));
  const pipeline = (device: GPUDevice, format: GPUTextureFormat) => {
    let p = s.pipelines.get(format);
    if (p) return p;
    s.module ??= device.createShaderModule({ label: 'post-fallback', code: FALLBACK_WGSL });
    p = device.createRenderPipeline({
      label: `post-fallback ${format}`,
      layout: device.createPipelineLayout({
        label: 'post-fallback',
        bindGroupLayouts: [layout(device)],
      }),
      vertex: { module: s.module, entryPoint: 'vs' },
      fragment: { module: s.module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    s.pipelines.set(format, p);
    return p;
  };
  return {
    name: o.name ?? 'post-fallback',
    queue: o.queue ?? 'post',
    source: { wgsl: ['packages/render-graph/src/standard/fallback.ts'] },
    reads: [o.source],
    writes: [o.target],
    encode(encoder, ctx) {
      if (!o.active()) return;
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const src = ctx.resources.texture(o.source);
      const dst = ctx.resources.texture(o.target);
      let group = s.groups.get(src.texture);
      if (!group) {
        group = device.createBindGroup({
          label: 'post-fallback',
          layout: layout(device),
          entries: [{ binding: 0, resource: src.mip(0) }],
        });
        s.groups.set(src.texture, group);
      }
      const pass = encoder.beginRenderPass({
        label: 'post-fallback',
        colorAttachments: [{ view: dst.mip(0), loadOp: 'clear', storeOp: 'store' }],
      });
      setActiveViewport(pass, ctx.activeRect);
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
