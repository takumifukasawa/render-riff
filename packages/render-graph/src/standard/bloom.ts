/**
 * Bloom (decision 0011 #17): a multi-resolution Gaussian bloom in HDR (rgba16float), written from
 * the published algorithm (Kawase, GDC 2004: blur at several resolutions and add them up, as
 * KAYAC's lightweight-bloom article describes it) with a Karis-weighted first downsample
 * (Jimenez, SIGGRAPH 2014). No engine or article code is copied.
 *
 * Per frame, for `n = levels` levels (mips 0..n-1 of ONE texture `levels`, written level by level:
 * WebGPU has no automatic mipmaps):
 *
 * 1. prefilter  scene (render size) -> level 0 (half size). A 4x4 texel footprint as four 2x2
 *               boxes; each box: NaN / Inf guard per texel (`finite3`, #15), average, bright pass
 *               (threshold + quadratic soft knee), Karis weight 1 / (1 + luma). Their weighted
 *               mean is the texel.
 * 2. per level  downsample (level i-1 -> i, four bilinear taps = a 4x4 box; skipped for level 0),
 *               then a separable Gaussian (BLOOM_BLUR_WEIGHTS: horizontal into the scratch texture
 *               `combine` at the same mip, vertical back).
 * 3. combine    from the coarsest level up, in `combine`: C[n-1] = w[n-1] L[n-1],
 *               C[i] = w[i] L[i] + tent-upsample(C[i+1]). `w` = bloomLevelWeights(spread): sum 1.
 *
 * `combine` mip 0 (half size) is the bloom; the tonemap pass adds it (x intensity x tint) to the
 * scene. With `enabled` false the pass records nothing (the tonemap pass then ignores it).
 * Plain object + closures (no class).
 */
import type { GraphPass } from '../pass';
import type { TextureDecl, TextureHandle } from '../resources';
import type { ActiveRect } from '../dyn-res';
import { ACTIVE_UV_WGSL, activeSizeOf, setActiveViewport, type Size } from './active';
import { BLOOM_MAX_LEVELS, BLUR_WGSL, bloomLevelWeights, POST_COMMON_WGSL } from './post-math';
import { DEFAULT_BLOOM_SETTINGS, type BloomSettings } from '@render-riff/features';

/** GPUShaderStage.FRAGMENT / GPUBufferUsage.UNIFORM | COPY_DST (spec values). */
const FRAGMENT = 2;
const UNIFORM_COPY_DST = 0x0040 | 0x0008;

export { DEFAULT_BLOOM_SETTINGS, type BloomSettings };

/** The two textures the bloom needs: half the render size, BLOOM_MAX_LEVELS mips each. */
export function bloomTextures(names: { levels: string; combine: string }): TextureDecl[] {
  const base = {
    kind: 'texture',
    format: 'rgba16float',
    size: { scale: 0.5 },
    mips: BLOOM_MAX_LEVELS,
  } as const;
  return [
    { ...base, name: names.levels },
    { ...base, name: names.combine },
  ];
}

const PREFILTER_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
struct Pre { threshold: f32, knee: f32, _a: f32, _b: f32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<uniform> u: Pre;
/** T419b: xy = active size of the source, zw = of the target level. */
@group(0) @binding(2) var<uniform> act: vec4f;

fn bright(c: vec3f) -> vec3f {
  let br = max(c.r, max(c.g, c.b));
  let k = u.threshold * u.knee;
  var soft = clamp(br - u.threshold + k, 0.0, 2.0 * k);
  soft = soft * soft / (4.0 * k + 1e-5);
  return c * (max(soft, br - u.threshold) / max(br, 1e-5));
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let size = vec2i(act.xy);
  let dst = act.zw;
  // 4x4 footprint centred on this texel's centre in source texels
  let o = vec2i(round(pos.xy * vec2f(size) / dst)) - vec2i(2);
  var sum = vec3f(0.0);
  var wsum = 0.0;
  for (var by = 0; by < 2; by++) {
    for (var bx = 0; bx < 2; bx++) {
      var box = vec3f(0.0);
      for (var j = 0; j < 2; j++) {
        for (var i = 0; i < 2; i++) {
          let p = clamp(o + vec2i(bx * 2 + i, by * 2 + j), vec2i(0), size - vec2i(1));
          box += finite3(textureLoad(src, p, 0).rgb);
        }
      }
      let b = bright(box * 0.25);
      let w = 1.0 / (1.0 + luma(b));
      sum += b * w;
      wsum += w;
    }
  }
  return vec4f(sum / wsum, 1.0);
}
`;

/** Exported for post.test.ts (T419R: the full-rect branch keeps the pre-T419 taps). */
export const BLOOM_DOWNSAMPLE_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
/** T419b: xy = active size of the source level, zw = of the target level. */
@group(0) @binding(2) var<uniform> act: vec4f;
${ACTIVE_UV_WGSL}

fn tap(px: vec2f) -> vec3f {
  return textureSampleLevel(src, samp, rrActiveUv(px, act.xy, vec2f(textureDimensions(src))), 0.0).rgb;
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let s = vec2u(textureDimensions(src));
  let d = vec2f(max(vec2u(1u), s >> vec2u(1u)));
  if (all(act.xy == vec2f(s)) && all(act.zw == d)) {
    // full rect (T419R): the pre-T419 taps verbatim, so the off path stays pixel-identical
    let uv = pos.xy / d;
    let t = 1.0 / vec2f(s);
    let c = textureSampleLevel(src, samp, uv + vec2f(-t.x, -t.y), 0.0).rgb
          + textureSampleLevel(src, samp, uv + vec2f( t.x, -t.y), 0.0).rgb
          + textureSampleLevel(src, samp, uv + vec2f(-t.x,  t.y), 0.0).rgb
          + textureSampleLevel(src, samp, uv + vec2f( t.x,  t.y), 0.0).rgb;
    return vec4f(c * 0.25, 1.0);
  }
  let p = pos.xy / act.zw * act.xy; // in source texels
  // four bilinear taps on texel corners = the mean of a 4x4 box
  let c = tap(p + vec2f(-1.0, -1.0))
        + tap(p + vec2f( 1.0, -1.0))
        + tap(p + vec2f(-1.0,  1.0))
        + tap(p + vec2f( 1.0,  1.0));
  return vec4f(c * 0.25, 1.0);
}
`;

const BLUR_SHADER = /* wgsl */ `
${POST_COMMON_WGSL}
${BLUR_WGSL}
@group(0) @binding(0) var src: texture_2d<f32>;
/** T419b: xy = active size of the level. */
@group(0) @binding(1) var<uniform> act: vec4f;

fn blur(pos: vec2f, dir: vec2i) -> vec4f {
  let size = vec2i(act.xy);
  let p = vec2i(pos);
  var c = vec3f(0.0);
  for (var k = -BLUR_R; k <= BLUR_R; k++) {
    let q = clamp(p + dir * k, vec2i(0), size - vec2i(1));
    c += BLUR_W[k + BLUR_R] * textureLoad(src, q, 0).rgb;
  }
  return vec4f(c, 1.0);
}

@fragment fn fsH(@builtin(position) pos: vec4f) -> @location(0) vec4f { return blur(pos.xy, vec2i(1, 0)); }
@fragment fn fsV(@builtin(position) pos: vec4f) -> @location(0) vec4f { return blur(pos.xy, vec2i(0, 1)); }
`;

export const BLOOM_COMBINE_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
struct Comb { weight: f32, coarse: f32, _a: f32, _b: f32 };
@group(0) @binding(0) var fine: texture_2d<f32>;
@group(0) @binding(1) var coarse: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var<uniform> u: Comb;
/** T419b: xy = active size of the fine level, zw = of the coarse level. */
@group(0) @binding(4) var<uniform> act: vec4f;
${ACTIVE_UV_WGSL}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  var c = u.weight * textureLoad(fine, vec2i(pos.xy), 0).rgb;
  if (u.coarse > 0.0) {
    // 3x3 tent on the coarser level (bilinear taps one coarse texel apart)
    let dims = vec2f(textureDimensions(coarse));
    let fineDims = vec2f(textureDimensions(fine));
    var up = vec3f(0.0);
    if (all(act.xy == fineDims) && all(act.zw == dims)) {
      // full rect (T419R): the pre-T419 taps verbatim, so the off path stays pixel-identical
      let uv = pos.xy / fineDims;
      let t = 1.0 / dims;
      for (var j = -1; j <= 1; j++) {
        for (var i = -1; i <= 1; i++) {
          let w = f32((2 - abs(i)) * (2 - abs(j))) / 16.0;
          up += w * textureSampleLevel(coarse, samp, uv + vec2f(f32(i), f32(j)) * t, 0.0).rgb;
        }
      }
    } else {
      let p = pos.xy / act.xy * act.zw; // in coarse texels
      for (var j = -1; j <= 1; j++) {
        for (var i = -1; i <= 1; i++) {
          let w = f32((2 - abs(i)) * (2 - abs(j))) / 16.0;
          let uv = rrActiveUv(p + vec2f(f32(i), f32(j)), act.zw, dims);
          up += w * textureSampleLevel(coarse, samp, uv, 0.0).rgb;
        }
      }
    }
    c += up;
  }
  return vec4f(c, 1.0);
}
`;

export interface BloomPassOptions {
  name?: string;
  queue?: string;
  /** Scene-linear HDR source (`scene`). */
  source: string;
  /** The level chain (mips) and the scratch / combine texture (`bloomTextures`). */
  levels: string;
  combine: string;
  /** Read once per frame. */
  settings: () => BloomSettings;
}

interface Pipelines {
  prefilter: GPURenderPipeline;
  downsample: GPURenderPipeline;
  blurH: GPURenderPipeline;
  blurV: GPURenderPipeline;
  combine: GPURenderPipeline;
  layouts: {
    load1: GPUBindGroupLayout;
    pre: GPUBindGroupLayout;
    sample1: GPUBindGroupLayout;
    combine: GPUBindGroupLayout;
  };
}

/**
 * T419b: the active size of each of the `n` bloom levels for the view's active rect: level 0 at
 * the levels texture's scale of the render size, then halved per level (as the mips). With the
 * full rect these are exactly the mip sizes.
 */
export function bloomActiveLevels(
  active: ActiveRect,
  render: Size,
  levels: Size,
  n: number,
): Size[] {
  const a0 = activeSizeOf(active, render, levels);
  return Array.from({ length: n }, (_, i) => ({
    width: Math.max(1, Math.min(levels.width >> i, a0.width >> i)),
    height: Math.max(1, Math.min(levels.height >> i, a0.height >> i)),
  }));
}

/** Number of levels actually run for a texture with `mips` levels. */
export const bloomLevelCount = (s: BloomSettings, mips: number): number =>
  Math.max(1, Math.min(Math.round(s.levels) || 1, mips, BLOOM_MAX_LEVELS));

export function createBloomPass<V = unknown>(o: BloomPassOptions): GraphPass<V> {
  const FORMAT: GPUTextureFormat = 'rgba16float';
  const s = {
    device: null as GPUDevice | null,
    pipes: null as Pipelines | null,
    sampler: null as GPUSampler | null,
    pre: null as GPUBuffer | null,
    /** Combine uniforms per level count (views of different sizes may run different counts). */
    comb: new Map<number, GPUBuffer[]>(),
    groups: new WeakMap<GPUTexture, Map<string, GPUBindGroup>>(),
    cur: DEFAULT_BLOOM_SETTINGS,
    frame: -1,
    written: new Map<number, number>(),
    /** T419b: the active-size uniform of each (view, draw). */
    acts: new Map<string, GPUBuffer>(),
    /** T419R: the last values written to each `acts` buffer (no write while unchanged). */
    actVals: new Map<string, string>(),
  };
  const reset = (device: GPUDevice | null) => {
    s.pre?.destroy();
    for (const b of s.acts.values()) b.destroy();
    s.acts = new Map();
    s.actVals = new Map();
    for (const set of s.comb.values()) for (const b of set) b.destroy();
    s.device = device;
    s.pipes = null;
    s.sampler = null;
    s.pre = null;
    s.comb = new Map();
    s.written = new Map();
    s.groups = new WeakMap();
  };
  const pipelines = (device: GPUDevice): Pipelines => {
    if (s.pipes) return s.pipes;
    const tex = (sampleType: GPUTextureSampleType, binding: number): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: FRAGMENT,
      texture: { sampleType },
    });
    const samp = (binding: number): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: FRAGMENT,
      sampler: { type: 'filtering' },
    });
    const ubo = (binding: number): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: FRAGMENT,
      buffer: { type: 'uniform' },
    });
    const layouts = {
      load1: device.createBindGroupLayout({
        label: 'bloom load',
        entries: [tex('unfilterable-float', 0), ubo(1)],
      }),
      pre: device.createBindGroupLayout({
        label: 'bloom prefilter',
        entries: [tex('unfilterable-float', 0), ubo(1), ubo(2)],
      }),
      sample1: device.createBindGroupLayout({
        label: 'bloom downsample',
        entries: [tex('float', 0), samp(1), ubo(2)],
      }),
      combine: device.createBindGroupLayout({
        label: 'bloom combine',
        entries: [tex('unfilterable-float', 0), tex('float', 1), samp(2), ubo(3), ubo(4)],
      }),
    };
    const make = (label: string, code: string, layout: GPUBindGroupLayout, entryPoint = 'fs') => {
      const module = device.createShaderModule({ label: `bloom ${label}`, code });
      return device.createRenderPipeline({
        label: `bloom ${label}`,
        layout: device.createPipelineLayout({
          label: `bloom ${label}`,
          bindGroupLayouts: [layout],
        }),
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint, targets: [{ format: FORMAT }] },
        primitive: { topology: 'triangle-list' },
      });
    };
    s.pipes = {
      prefilter: make('prefilter', PREFILTER_WGSL, layouts.pre),
      downsample: make('downsample', BLOOM_DOWNSAMPLE_WGSL, layouts.sample1),
      blurH: make('blur h', BLUR_SHADER, layouts.load1, 'fsH'),
      blurV: make('blur v', BLUR_SHADER, layouts.load1, 'fsV'),
      combine: make('combine', BLOOM_COMBINE_WGSL, layouts.combine),
      layouts,
    };
    return s.pipes;
  };
  const prefilterBuffer = (device: GPUDevice): GPUBuffer =>
    (s.pre ??= device.createBuffer({
      label: 'bloom prefilter',
      size: 16,
      usage: UNIFORM_COPY_DST,
    }));
  /** Combine uniforms for `n` levels, (re)written with this frame's weights once per frame. */
  const combineBuffers = (device: GPUDevice, n: number, weights: number[]): GPUBuffer[] => {
    let set = s.comb.get(n);
    if (!set) {
      set = Array.from({ length: n }, (_, i) =>
        device.createBuffer({
          label: `bloom combine ${n}/${i}`,
          size: 16,
          usage: UNIFORM_COPY_DST,
        }),
      );
      s.comb.set(n, set);
    }
    if (s.written.get(n) !== s.frame) {
      s.written.set(n, s.frame);
      for (let i = 0; i < n; i++)
        device.queue.writeBuffer(
          set[i]!,
          0,
          new Float32Array([weights[i]!, i < n - 1 ? 1 : 0, 0, 0]),
        );
    }
    return set;
  };
  /** Bind groups per (owning texture, key); rebuilt when a texture is reallocated. */
  const group = (
    device: GPUDevice,
    owner: GPUTexture,
    key: string,
    make: () => GPUBindGroupDescriptor,
  ): GPUBindGroup => {
    let m = s.groups.get(owner);
    if (!m) s.groups.set(owner, (m = new Map()));
    let g = m.get(key);
    if (!g) m.set(key, (g = device.createBindGroup(make())));
    return g;
  };
  /** The active-size uniform of one draw of one view, written with `a` (src) and `b` (dst). */
  const act = (device: GPUDevice, key: string, a: Size, b: Size): GPUBuffer => {
    let buf = s.acts.get(key);
    if (!buf)
      s.acts.set(
        key,
        (buf = device.createBuffer({
          label: `bloom active ${key}`,
          size: 16,
          usage: UNIFORM_COPY_DST,
        })),
      );
    const v = `${a.width},${a.height},${b.width},${b.height}`;
    if (s.actVals.get(key) !== v) {
      s.actVals.set(key, v);
      device.queue.writeBuffer(buf, 0, new Float32Array([a.width, a.height, b.width, b.height]));
    }
    return buf;
  };
  const draw = (
    encoder: GPUCommandEncoder,
    label: string,
    target: GPUTextureView,
    pipe: GPURenderPipeline,
    bg: GPUBindGroup,
    size: Size,
  ) => {
    const pass = encoder.beginRenderPass({
      label: `bloom ${label}`,
      colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store' }],
    });
    setActiveViewport(pass, size);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.draw(3);
    pass.end();
  };

  return {
    name: o.name ?? 'bloom',
    queue: o.queue ?? 'post',
    source: { wgsl: ['packages/render-graph/src/standard/bloom.ts'] },
    reads: [o.source],
    writes: [o.levels, o.combine],
    prepareFrame(_frame, device) {
      if (s.device !== device) reset(device);
      s.cur = o.settings();
      s.frame++;
      if (!s.cur.enabled) return;
      device.queue.writeBuffer(
        prefilterBuffer(device),
        0,
        new Float32Array([Math.max(0, s.cur.threshold), Math.max(0, s.cur.knee), 0, 0]),
      );
    },
    encode(encoder, ctx) {
      const cur = s.cur;
      if (!cur.enabled) return;
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const p = pipelines(device);
      const src = ctx.resources.texture(o.source);
      const lv: TextureHandle = ctx.resources.texture(o.levels);
      const cb: TextureHandle = ctx.resources.texture(o.combine);
      const n = bloomLevelCount(cur, lv.mipLevelCount);
      const comb = combineBuffers(device, n, bloomLevelWeights(cur.spread, n));
      s.sampler ??= device.createSampler({
        label: 'bloom linear clamp',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      const sampler = s.sampler;
      const vn = ctx.view.name;
      const sceneA = activeSizeOf(ctx.activeRect, ctx.renderSize, src);
      const A = bloomActiveLevels(ctx.activeRect, ctx.renderSize, lv, n);

      // 1. + 2.: levels
      for (let i = 0; i < n; i++) {
        if (i === 0) {
          const a = act(device, `${vn}/pre`, sceneA, A[0]!);
          const bg = group(device, src.texture, `pre/${lv.version}/${vn}`, () => ({
            label: 'bloom prefilter',
            layout: p.layouts.pre,
            entries: [
              { binding: 0, resource: src.mip(0) },
              { binding: 1, resource: { buffer: prefilterBuffer(device) } },
              { binding: 2, resource: { buffer: a } },
            ],
          }));
          draw(encoder, 'prefilter', lv.mip(0), p.prefilter, bg, A[0]!);
        } else {
          const a = act(device, `${vn}/down/${i}`, A[i - 1]!, A[i]!);
          const bg = group(device, lv.texture, `down/${i}/${vn}`, () => ({
            label: `bloom downsample ${i}`,
            layout: p.layouts.sample1,
            entries: [
              { binding: 0, resource: lv.mip(i - 1) },
              { binding: 1, resource: sampler },
              { binding: 2, resource: { buffer: a } },
            ],
          }));
          draw(encoder, `downsample ${i}`, lv.mip(i), p.downsample, bg, A[i]!);
        }
        const ab = act(device, `${vn}/blur/${i}`, A[i]!, A[i]!);
        const h = group(device, lv.texture, `blurH/${i}/${vn}`, () => ({
          label: `bloom blur h ${i}`,
          layout: p.layouts.load1,
          entries: [
            { binding: 0, resource: lv.mip(i) },
            { binding: 1, resource: { buffer: ab } },
          ],
        }));
        draw(encoder, `blur h ${i}`, cb.mip(i), p.blurH, h, A[i]!);
        const v = group(device, cb.texture, `blurV/${i}/${vn}`, () => ({
          label: `bloom blur v ${i}`,
          layout: p.layouts.load1,
          entries: [
            { binding: 0, resource: cb.mip(i) },
            { binding: 1, resource: { buffer: ab } },
          ],
        }));
        draw(encoder, `blur v ${i}`, lv.mip(i), p.blurV, v, A[i]!);
      }
      // 3.: combine, coarsest first (the coarsest binds its own level as an unused `coarse`)
      for (let i = n - 1; i >= 0; i--) {
        const last = i === n - 1;
        const a = act(device, `${vn}/comb/${i}`, A[i]!, last ? A[i]! : A[i + 1]!);
        const bg = group(device, cb.texture, `comb/${n}/${i}/${lv.version}/${vn}`, () => ({
          label: `bloom combine ${i}`,
          layout: p.layouts.combine,
          entries: [
            { binding: 0, resource: lv.mip(i) },
            { binding: 1, resource: last ? lv.mip(i) : cb.mip(i + 1) },
            { binding: 2, resource: sampler },
            { binding: 3, resource: { buffer: comb[i]! } },
            { binding: 4, resource: { buffer: a } },
          ],
        }));
        draw(encoder, `combine ${i}`, cb.mip(i), p.combine, bg, A[i]!);
      }
    },
    destroy() {
      reset(null);
    },
  };
}
