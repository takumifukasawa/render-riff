/**
 * Tonemap (decision 0011 #18, queue `post`): scene-linear HDR + bloom -> display-linear [0, 1].
 *
 *   c = finite3(scene) + finite3(bloom) * tint * intensity      (bloom only when enabled)
 *   c = c * 2^exposure
 *   out = tonemapCurve(c, mode)                                  (ACES Hill fit by default)
 *
 * The bloom (half size, `combine` mip 0) is upsampled bilinearly. `scene` is read texel exact.
 * The output is linear (the sRGB OETF stays in `encode`, #9). Plain object + closures.
 */
import { ACTIVE_UV_WGSL, activeSizeOf, setActiveViewport, type Size } from './active';
import type { GraphPass } from '../pass';
import type { BloomSettings } from './bloom';
import { exposureScale, POST_COMMON_WGSL, tonemapModeIndex } from './post-math';
import { DEFAULT_TONEMAP_SETTINGS, type TonemapSettings } from '@render-riff/features';

const FRAGMENT = 2;
const UNIFORM_COPY_DST = 0x0040 | 0x0008;

export { DEFAULT_TONEMAP_SETTINGS, type TonemapSettings };

export const TONEMAP_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
struct Tone {
  tint: vec3f,
  intensity: f32,
  exposure: f32,
  mode: u32,
  bloom: u32,
  _pad: u32,
  /** T419b: active size of the scene (xy) and of the bloom texture (zw); 0 = the whole texture. */
  act: vec4f,
};
${ACTIVE_UV_WGSL}
@group(0) @binding(0) var scene: texture_2d<f32>;
@group(0) @binding(1) var bloomTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var<uniform> u: Tone;

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  var c = finite3(textureLoad(scene, vec2i(pos.xy), 0).rgb);
  let sA = select(vec2f(textureDimensions(scene)), u.act.xy, u.act.x > 0.0);
  let bD = vec2f(textureDimensions(bloomTex));
  let bA = select(bD, u.act.zw, u.act.z > 0.0);
  let uv = rrActiveUv(pos.xy / sA * bA, bA, bD);
  let b = finite3(textureSampleLevel(bloomTex, samp, uv, 0.0).rgb);
  // select, not a multiply by 0: stale bloom content never leaks in while bloom is off
  c += select(vec3f(0.0), b * u.tint * u.intensity, u.bloom != 0u);
  return vec4f(tonemapCurve(c * u.exposure, u.mode), 1.0);
}
`;

export interface TonemapPassOptions {
  name?: string;
  queue?: string;
  /** Scene-linear HDR (`scene`). */
  source: string;
  /** The bloom result (mip 0 is read). */
  bloom: string;
  /** Display-linear target (rgba16float). */
  target: string;
  settings: () => TonemapSettings;
  /** The bloom term of one view (V402: the scene view can drop it; the block is per view). */
  bloomSettings: (view: string) => BloomSettings;
}

/**
 * The tonemap uniform block (48 bytes) for the current settings. `act` (T419b): the active sizes
 * of the scene and the bloom texture; absent = the whole textures.
 */
export function tonemapUniform(
  t: TonemapSettings,
  b: BloomSettings,
  act?: { scene: Size; bloom: Size },
): ArrayBuffer {
  const buf = new ArrayBuffer(48);
  const f = new Float32Array(buf);
  const u = new Uint32Array(buf);
  f[0] = b.tint[0];
  f[1] = b.tint[1];
  f[2] = b.tint[2];
  f[3] = Math.max(0, b.intensity);
  f[4] = exposureScale(t.exposure);
  u[5] = Math.max(0, tonemapModeIndex(t.mode));
  u[6] = b.enabled ? 1 : 0;
  if (act) {
    f[8] = act.scene.width;
    f[9] = act.scene.height;
    f[10] = act.bloom.width;
    f[11] = act.bloom.height;
  }
  return buf;
}

export function createTonemapPass<V = unknown>(o: TonemapPassOptions): GraphPass<V> {
  const s = {
    device: null as GPUDevice | null,
    layout: null as GPUBindGroupLayout | null,
    pipelines: new Map<GPUTextureFormat, GPURenderPipeline>(),
    module: null as GPUShaderModule | null,
    sampler: null as GPUSampler | null,
    ubos: new Map<string, GPUBuffer>(),
    groups: new WeakMap<GPUTexture, Map<GPUTexture, GPUBindGroup>>(),
  };
  const reset = (device: GPUDevice | null) => {
    for (const b of s.ubos.values()) b.destroy();
    s.device = device;
    s.layout = null;
    s.pipelines.clear();
    s.module = null;
    s.sampler = null;
    s.ubos.clear();
    s.groups = new WeakMap();
  };
  const layout = (device: GPUDevice) =>
    (s.layout ??= device.createBindGroupLayout({
      label: 'tonemap',
      entries: [
        { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
        { binding: 1, visibility: FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 3, visibility: FRAGMENT, buffer: { type: 'uniform' } },
      ],
    }));
  const pipeline = (device: GPUDevice, format: GPUTextureFormat) => {
    let p = s.pipelines.get(format);
    if (p) return p;
    s.module ??= device.createShaderModule({ label: 'tonemap', code: TONEMAP_WGSL });
    p = device.createRenderPipeline({
      label: `tonemap ${format}`,
      layout: device.createPipelineLayout({ label: 'tonemap', bindGroupLayouts: [layout(device)] }),
      vertex: { module: s.module, entryPoint: 'vs' },
      fragment: { module: s.module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    s.pipelines.set(format, p);
    return p;
  };
  // one uniform block per view (the views' bloom terms can differ, V402)
  const ubo = (device: GPUDevice, view: string) => {
    let b = s.ubos.get(view);
    if (!b)
      s.ubos.set(
        view,
        (b = device.createBuffer({ label: 'tonemap', size: 48, usage: UNIFORM_COPY_DST })),
      );
    return b;
  };
  return {
    name: o.name ?? 'tonemap',
    queue: o.queue ?? 'post',
    source: { wgsl: ['packages/render-graph/src/standard/tonemap.ts'] },
    reads: [o.source, o.bloom],
    writes: [o.target],
    prepare(ctx) {
      const device = ctx.device;
      if (s.device !== device) reset(device);
      device.queue.writeBuffer(
        ubo(device, ctx.view.name),
        0,
        tonemapUniform(o.settings(), o.bloomSettings(ctx.view.name), {
          scene: ctx.activeRect,
          bloom: activeSizeOf(ctx.activeRect, ctx.renderSize, ctx.resources.texture(o.bloom)),
        }),
      );
    },
    encode(encoder, ctx) {
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const src = ctx.resources.texture(o.source);
      const bloom = ctx.resources.texture(o.bloom);
      const dst = ctx.resources.texture(o.target);
      s.sampler ??= device.createSampler({
        label: 'tonemap bloom',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      let m = s.groups.get(src.texture);
      if (!m) s.groups.set(src.texture, (m = new Map()));
      let group = m.get(bloom.texture);
      if (!group) {
        group = device.createBindGroup({
          label: 'tonemap',
          layout: layout(device),
          entries: [
            { binding: 0, resource: src.mip(0) },
            { binding: 1, resource: bloom.mip(0) },
            { binding: 2, resource: s.sampler },
            { binding: 3, resource: { buffer: ubo(device, ctx.view.name) } },
          ],
        });
        m.set(bloom.texture, group);
      }
      const pass = encoder.beginRenderPass({
        label: 'tonemap',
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
