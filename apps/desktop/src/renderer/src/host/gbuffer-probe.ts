/**
 * G-buffer bandwidth probe (T414, decision 0011 #19 "layout decided after measuring"): GPU time
 * of a full-screen G-buffer write + a full-screen deferred lighting read for candidate layouts,
 * at a given size (1080p for the decision). Test hooks only (`graph.gbufferTiming`).
 *
 * Per layout one frame = (1) a full-screen triangle writing `scene` (rgba16float, emissive) +
 * the layout's G-buffer targets + depth32float (procedural values per pixel, so nothing folds),
 * then (2) a full-screen lighting pass that textureLoads every target + depth and ADDS a
 * one-light GGX-ish result into `scene` (blend one + one). The `forward` row is the baseline:
 * (1) with no G-buffer targets and the lighting maths inline (one pass). GPU ms = timestamp at
 * the start of (1) to the end of (2); frames run one at a time, layouts alternate in blocks of 10.
 * Plain functions.
 */

export interface GBufferProbeLayout {
  name: string;
  /** G-buffer target formats (after `scene`). */
  formats: GPUTextureFormat[];
}

/** The candidates (decision 0011 addendum lists the numbers). */
export const GBUFFER_PROBE_LAYOUTS: readonly GBufferProbeLayout[] = [
  { name: 'forward', formats: [] },
  // albedo+id / normal xyz + roughness / metallic + velocity xy + spare (24 B)
  { name: 'fat-3x16f', formats: ['rgba16float', 'rgba16float', 'rgba16float'] },
  // albedo+id / oct normal + roughness + metallic (16f) / velocity (16 B)
  { name: 'mixed-8-16f-rg16f', formats: ['rgba8unorm', 'rgba16float', 'rg16float'] },
  // albedo+metallic / oct normal 10:10 + roughness 10 + id 2 / velocity (12 B)
  { name: 'compact-8-10a2-rg16f', formats: ['rgba8unorm', 'rgb10a2unorm', 'rg16float'] },
  // the same without the velocity target (8 B)
  { name: 'compact-no-velocity', formats: ['rgba8unorm', 'rgb10a2unorm'] },
];

export interface GBufferTimingOptions {
  width: number;
  height: number;
  /** Frames per layout. */
  frames: number;
}

export interface GBufferTimingRow {
  name: string;
  bytesPerPixel: number;
  gpu: { median: number; mean: number } | null;
  wall: { median: number; mean: number };
}

const comps = (f: GPUTextureFormat): number => (f === 'rg16float' ? 2 : 4);
const bytes = (f: GPUTextureFormat): number =>
  f === 'rgba16float' ? 8 : f === 'rg16float' || f === 'rgba8unorm' || f === 'rgb10a2unorm' ? 4 : 8;

const VS = /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
fn h(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453); }
fn shade(n: vec3f, a: vec3f, r: f32) -> vec3f {
  let l = normalize(vec3f(0.3, 0.8, 0.5));
  let v = vec3f(0.0, 0.0, 1.0);
  let hh = normalize(l + v);
  let nl = max(dot(n, l), 0.0);
  let nh = max(dot(n, hh), 0.0);
  let a2 = r * r * r * r;
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return (a / 3.14159 + vec3f(a2 / (3.14159 * d * d + 1e-6)) * 0.04) * nl * 3.0;
}
`;

function writeWgsl(formats: GPUTextureFormat[]): string {
  const outs = formats
    .map((f, i) => `@location(${i + 1}) g${i}: ${comps(f) === 2 ? 'vec2f' : 'vec4f'},`)
    .join(' ');
  const sets = formats
    .map((f, i) =>
      comps(f) === 2
        ? `o.g${i} = vec2f(r, 1.0 - r) * 0.01;`
        : `o.g${i} = vec4f(r, fract(r * 3.0), fract(r * 7.0), 0.5);`,
    )
    .join('\n  ');
  const forward = formats.length === 0;
  return `${VS}
struct O { @location(0) scene: vec4f, ${outs} @builtin(frag_depth) depth: f32 };
@fragment fn fs(@builtin(position) p: vec4f) -> O {
  let r = h(p.xy);
  var o: O;
  ${forward ? 'o.scene = vec4f(shade(normalize(vec3f(r, 1.0, 0.5)), vec3f(r), 0.5), 1.0);' : 'o.scene = vec4f(0.0, 0.0, 0.0, 1.0);'}
  ${sets}
  o.depth = 0.5 + r * 0.25;
  return o;
}
`;
}

function lightWgsl(formats: GPUTextureFormat[]): string {
  const decl = formats
    .map((_, i) => `@group(0) @binding(${i + 1}) var t${i}: texture_2d<f32>;`)
    .join('\n');
  const loads = formats.map((_, i) => `let s${i} = textureLoad(t${i}, px, 0);`).join('\n  ');
  const sum = formats.map((_, i) => `s${i}`).join(' + ');
  return `${VS}
@group(0) @binding(0) var dep: texture_depth_2d;
${decl}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let px = vec2i(p.xy);
  let d = textureLoad(dep, px, 0);
  ${loads}
  let m = ${sum};
  let n = normalize(vec3f(m.x, 1.0, m.y) + vec3f(d));
  return vec4f(shade(n, vec3f(m.z), clamp(m.w, 0.05, 1.0)), 0.0);
}
`;
}

const stat = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return { median: s[Math.floor(s.length / 2)]!, mean: s.reduce((a, b) => a + b, 0) / s.length };
};

interface Built {
  layout: GBufferProbeLayout;
  textures: GPUTexture[];
  write: GPURenderPipeline;
  light: GPURenderPipeline | null;
  group: GPUBindGroup | null;
  views: GPUTextureView[];
  depth: GPUTextureView;
  scene: GPUTextureView;
}

function build(device: GPUDevice, l: GBufferProbeLayout, w: number, h: number): Built {
  const tex = (format: GPUTextureFormat) =>
    device.createTexture({
      label: `gbuffer probe ${l.name} ${format}`,
      size: [w, h],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
  const scene = tex('rgba16float');
  const depth = tex('depth32float');
  const g = l.formats.map(tex);
  const wm = device.createShaderModule({ code: writeWgsl(l.formats) });
  const write = device.createRenderPipeline({
    label: `gbuffer probe write ${l.name}`,
    layout: 'auto',
    vertex: { module: wm, entryPoint: 'vs' },
    fragment: {
      module: wm,
      entryPoint: 'fs',
      targets: [{ format: 'rgba16float' }, ...l.formats.map((format) => ({ format }))],
    },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  });
  let light: GPURenderPipeline | null = null;
  let group: GPUBindGroup | null = null;
  if (l.formats.length) {
    const lm = device.createShaderModule({ code: lightWgsl(l.formats) });
    const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one', operation: 'add' };
    light = device.createRenderPipeline({
      label: `gbuffer probe light ${l.name}`,
      layout: 'auto',
      vertex: { module: lm, entryPoint: 'vs' },
      fragment: {
        module: lm,
        entryPoint: 'fs',
        targets: [{ format: 'rgba16float', blend: { color: add, alpha: add } }],
      },
    });
    group = device.createBindGroup({
      layout: light.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: depth.createView() },
        ...g.map((t, i) => ({ binding: i + 1, resource: t.createView() })),
      ],
    });
  }
  return {
    layout: l,
    textures: [scene, depth, ...g],
    write,
    light,
    group,
    views: g.map((t) => t.createView()),
    depth: depth.createView(),
    scene: scene.createView(),
  };
}

function encode(device: GPUDevice, b: Built, qs: GPUQuerySet | null): GPUCommandBuffer {
  const enc = device.createCommandEncoder({ label: 'gbuffer probe' });
  const p1 = enc.beginRenderPass({
    colorAttachments: [
      { view: b.scene, loadOp: 'clear', storeOp: 'store' },
      ...b.views.map((view) => ({ view, loadOp: 'clear' as const, storeOp: 'store' as const })),
    ],
    depthStencilAttachment: {
      view: b.depth,
      depthClearValue: 1,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    },
    timestampWrites: qs
      ? {
          querySet: qs,
          beginningOfPassWriteIndex: 0,
          ...(b.light ? {} : { endOfPassWriteIndex: 1 }),
        }
      : undefined,
  });
  p1.setPipeline(b.write);
  p1.draw(3);
  p1.end();
  if (b.light && b.group) {
    const p2 = enc.beginRenderPass({
      colorAttachments: [{ view: b.scene, loadOp: 'load', storeOp: 'store' }],
      timestampWrites: qs ? { querySet: qs, endOfPassWriteIndex: 1 } : undefined,
    });
    p2.setPipeline(b.light);
    p2.setBindGroup(0, b.group);
    p2.draw(3);
    p2.end();
  }
  return enc.finish();
}

/** Run every candidate layout at o.width x o.height and return the GPU / wall ms per frame. */
export async function gbufferTiming(
  device: GPUDevice,
  o: GBufferTimingOptions,
  layouts: readonly GBufferProbeLayout[] = GBUFFER_PROBE_LAYOUTS,
): Promise<GBufferTimingRow[]> {
  const ts = device.features.has('timestamp-query');
  const qs = ts ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
  const qResolve = ts
    ? device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      })
    : null;
  const qRead = ts
    ? device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    : null;
  const built = layouts.map((l) => build(device, l, o.width, o.height));
  const gpu = built.map(() => [] as number[]);
  const wall = built.map(() => [] as number[]);
  try {
    for (const b of built) {
      device.queue.submit([encode(device, b, null)]);
      await device.queue.onSubmittedWorkDone();
    }
    const blocks = Math.ceil(o.frames / 10);
    for (let block = 0; block < blocks; block++) {
      for (let li = 0; li < built.length; li++) {
        const b = built[li]!;
        for (let i = 0; i < 10; i++) {
          const cmds = [encode(device, b, qs)];
          if (qs) {
            const e = device.createCommandEncoder();
            e.resolveQuerySet(qs, 0, 2, qResolve!, 0);
            e.copyBufferToBuffer(qResolve!, 0, qRead!, 0, 16);
            cmds.push(e.finish());
          }
          const t0 = performance.now();
          device.queue.submit(cmds);
          await device.queue.onSubmittedWorkDone();
          wall[li]!.push(performance.now() - t0);
          if (qRead) {
            await qRead.mapAsync(GPUMapMode.READ);
            const t = new BigInt64Array(qRead.getMappedRange().slice(0));
            qRead.unmap();
            const ms = Number(t[1]! - t[0]!) / 1e6;
            if (ms >= 0 && ms < 1000) gpu[li]!.push(ms);
          }
        }
      }
    }
    return built.map((b, i) => ({
      name: b.layout.name,
      bytesPerPixel: b.layout.formats.reduce((s, f) => s + bytes(f), 0),
      gpu: gpu[i]!.length ? stat(gpu[i]!) : null,
      wall: stat(wall[i]!),
    }));
  } finally {
    for (const b of built) for (const t of b.textures) t.destroy();
    qs?.destroy();
    qResolve?.destroy();
    qRead?.destroy();
  }
}
