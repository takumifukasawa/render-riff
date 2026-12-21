/**
 * Hybrid deferred lighting (T414, decision 0011 #19): the G-buffer clear and the full-screen
 * lighting pass. G-buffer contract: @render-riff/gpu-pass `gbuffer.ts`.
 *
 * - `gbufferClearPass`: clears the three G-buffer targets once per view (shading id 0 = unlit,
 *   velocity 0); put it in the first queue next to the scene / depth clear.
 * - `createLightingPass` (queue `lighting`, between `background` and `transparent`): per pixel
 *   with a lit shading id and depth < 1, reconstructs the world position from `depth` and the
 *   Camera block's `invViewProj`, decodes the material, sums every light of the light list
 *   (storage buffer, `lights.ts`) through the PBR-lite BRDF (`brdf.ts`) plus the ambient
 *   provider (`ambient.ts`), each light scaled by the shadow provider's `shadowFactor` (T415,
 *   `shadow.ts`, group 2; none = 1), and ADDS the result into `scene` (blend one + one): `scene` already
 *   holds the emissive / unlit colour the writers put there. Unlit pixels are discarded (the
 *   capture background, forward CG). Transparent / additive passes draw forward after it.
 *
 * Inputs from the host per view: the Camera uniform buffer (`camera(ctx)`, gpu-pass
 * CAMERA_WGSL). `settings()` per frame: `enabled` (false = nothing recorded: lit pixels show
 * their emissive only), `ambient` (scale of the ambient term, 0 = direct light only),
 * `direct` (scale of the lights). Plain data + functions.
 */
import { setActiveViewport } from './active';
import {
  CAMERA_WGSL,
  GBUFFER_ALBEDO,
  GBUFFER_NORMAL,
  GBUFFER_NAMES,
  GBUFFER_VELOCITY,
  GBUFFER_WGSL,
} from '@render-riff/gpu-pass';
import type { GraphPass, PassContext } from '../pass';
import { createCubeMipAmbient, type AmbientProvider } from './ambient';
import { BRDF_WGSL } from './brdf';
import { LIGHT_BYTES, LIGHT_WGSL, type LightList } from './lights';
import { NO_SHADOW_WGSL, type ShadowProvider } from './shadow';
import { DEFAULT_LIGHTING, type LightingSettings } from '@render-riff/features';

export const LIGHTING_QUEUE = 'lighting';
export const LIGHTING_PASS = 'lighting';
export const GBUFFER_CLEAR_PASS = 'gbuffer-clear';

export interface GBufferClearOptions {
  name?: string;
  queue?: string;
  views?: readonly string[];
}

export function gbufferClearPass<V = unknown>(o: GBufferClearOptions = {}): GraphPass<V> {
  return {
    name: o.name ?? GBUFFER_CLEAR_PASS,
    queue: o.queue ?? 'opaque',
    source: { wgsl: ['packages/render-graph/src/standard/lighting.ts'] },
    writes: [...GBUFFER_NAMES],
    views: o.views,
    encode(encoder, ctx) {
      const clear = (name: string, clearValue: GPUColor): GPURenderPassColorAttachment => ({
        view: ctx.resources.texture(name).mip(0),
        clearValue,
        loadOp: 'clear',
        storeOp: 'store',
      });
      encoder
        .beginRenderPass({
          label: `graph ${o.name ?? GBUFFER_CLEAR_PASS}`,
          colorAttachments: [
            clear(GBUFFER_ALBEDO, { r: 0, g: 0, b: 0, a: 0 }),
            clear(GBUFFER_NORMAL, { r: 0, g: 0, b: 1, a: 0 }),
            clear(GBUFFER_VELOCITY, { r: 0, g: 0, b: 0, a: 0 }),
          ],
        })
        .end();
    },
  };
}

export { DEFAULT_LIGHTING, type LightingSettings };

export interface LightingPassOptions<V> {
  name?: string;
  queue?: string;
  /** Where the lit result is added (default `scene`). */
  scene?: string;
  depth?: string;
  views?: readonly string[];
  /** The view's Camera uniform buffer (null = skip this view this frame). */
  camera: (ctx: PassContext<V>) => GPUBuffer | null;
  lights: () => LightList;
  /** Read every frame, once per view (V402: the scene view can differ, e.g. shadows off). */
  settings?: (view: string) => LightingSettings;
  /** Default: the cube-mip sky ambient. */
  ambient?: AmbientProvider;
  /**
   * T415: shadows (group 2, `shadow.ts`); absent = none. The host adds the provider's `passes`
   * (the map draw) to the graph itself.
   */
  shadow?: ShadowProvider<V>;
}

const PARAMS_BYTES = 32;

export function lightingWgsl(ambient: AmbientProvider, shadow?: { wgsl: string }): string {
  return /* wgsl */ `
${CAMERA_WGSL}
${GBUFFER_WGSL}
${BRDF_WGSL}
${LIGHT_WGSL}
struct LightingParams { count: u32, ambient: f32, direct: f32, shadows: f32, size: vec2f, _p: vec2f };
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var albedoTex: texture_2d<f32>;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var<storage, read> lights: array<Light>;
@group(0) @binding(5) var<uniform> params: LightingParams;
${ambient.wgsl}
${shadow?.wgsl ?? NO_SHADOW_WGSL}

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let d = textureLoad(depthTex, px, 0);
  let a = textureLoad(albedoTex, px, 0);
  if (d >= 1.0 || gbShadingId(a.a) != u32(SHADING_LIT)) { discard; }
  let g = textureLoad(normalTex, px, 0);
  let size = params.size; // T419b: the active rect (ndc spans it)
  let ndc = vec2f(pos.x / size.x * 2.0 - 1.0, 1.0 - pos.y / size.y * 2.0);
  let w4 = cam.invViewProj * vec4f(ndc, d, 1.0);
  let world = w4.xyz / w4.w;
  let eye = cam.invView[3].xyz;
  let v = normalize(eye - world);
  let n = gbOctDecode(g.xy);
  let roughness = g.z;
  let metallic = g.w;
  var c = vec3f(0.0);
  for (var i = 0u; i < params.count; i++) {
    let li = lights[i];
    var l = li.dirRange.xyz;
    var e = li.colorKind.rgb;
    if (li.colorKind.w == LIGHT_KIND_POINT || li.colorKind.w == LIGHT_KIND_SPOT) {
      let toL = li.position.xyz - world;
      let dist = length(toL);
      l = toL / max(dist, 1e-4);
      e = e * brdfPointFalloff(dist, li.dirRange.w);
      if (li.colorKind.w == LIGHT_KIND_SPOT) {
        // the axis TO the light is dirRange.xyz; the cone is about the opposite of that
        e = e * lightSpotCone(dot(li.dirRange.xyz, l), li.spot.xy);
      }
    }
    if (params.shadows > 0.5) { e = e * shadowFactor(world, n, i); }
    c += brdfDirect(a.rgb, roughness, metallic, n, v, l, e);
  }
  c *= params.direct;
  c += params.ambient * ambientLight(n, v, brdfDiffuse(a.rgb, metallic), brdfF0(a.rgb, metallic),
    max(roughness, BRDF_MIN_ROUGHNESS));
  // finite guard (decision 0011 #15): never add NaN / Inf to the scene
  let ok = all(c == c) && all(abs(c) < vec3f(65000.0));
  return vec4f(select(vec3f(0.0), max(c, vec3f(0.0)), ok), 0.0);
}
`;
}

export type LightingPass<V> = GraphPass<V> & {
  /** GPU light buffer capacity (records). */
  capacity(): number;
};

export function createLightingPass<V = unknown>(o: LightingPassOptions<V>): LightingPass<V> {
  const sceneName = o.scene ?? 'scene';
  const depthName = o.depth ?? 'depth';
  const ambient = o.ambient ?? createCubeMipAmbient();
  let device: GPUDevice | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let layout0: GPUBindGroupLayout | null = null;
  let layout1: GPUBindGroupLayout | null = null;
  let layout2: GPUBindGroupLayout | null = null;
  let noShadowGroup: GPUBindGroup | null = null;
  let format = '';
  let lightBuf: GPUBuffer | null = null;
  let capacity = 0;
  let uploaded = -1;
  // one params block per view (V402: the views' settings can differ)
  const paramsBufs = new Map<string, GPUBuffer>();
  let count = 0;
  const pdata = new ArrayBuffer(PARAMS_BYTES);
  const groups = new Map<string, { key: string; cam: GPUBuffer; group: GPUBindGroup }>();

  const release = () => {
    lightBuf?.destroy();
    for (const b of paramsBufs.values()) b.destroy();
    paramsBufs.clear();
    lightBuf = null;
    pipeline = null;
    capacity = 0;
    uploaded = -1;
    groups.clear();
    device = null;
  };

  return {
    name: o.name ?? LIGHTING_PASS,
    queue: o.queue ?? LIGHTING_QUEUE,
    source: { wgsl: ['packages/render-graph/src/standard/lighting.ts'] },
    reads: [depthName, GBUFFER_ALBEDO, GBUFFER_NORMAL, sceneName],
    writes: [sceneName],
    views: o.views,
    capacity: () => capacity,
    prepareFrame(_frame, d) {
      if (device !== d) {
        release();
        device = d;
      }
      const list = o.lights();
      if (list.count > capacity || !lightBuf) {
        let cap = Math.max(4, capacity);
        while (cap < list.count) cap *= 2;
        lightBuf?.destroy();
        lightBuf = d.createBuffer({
          label: 'lighting lights',
          size: cap * LIGHT_BYTES,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        capacity = cap;
        uploaded = -1;
        groups.clear();
      }
      if (uploaded !== list.version && list.count > 0) {
        d.queue.writeBuffer(lightBuf, 0, list.data, 0, list.count * (LIGHT_BYTES / 4));
      }
      uploaded = list.version;
      count = Math.min(list.count, capacity);
    },
    prepare(ctx) {
      const s = o.settings?.(ctx.view.name) ?? DEFAULT_LIGHTING;
      const d = ctx.device;
      if (!s.enabled || device !== d) return;
      let buf = paramsBufs.get(ctx.view.name);
      if (!buf) {
        buf = d.createBuffer({
          label: 'lighting params',
          size: PARAMS_BYTES,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        paramsBufs.set(ctx.view.name, buf);
      }
      new Uint32Array(pdata, 0, 1)[0] = count;
      const f = new Float32Array(pdata, 4, 3);
      f[0] = Number.isFinite(s.ambient) ? s.ambient : 0;
      f[1] = Number.isFinite(s.direct) ? s.direct : 0;
      f[2] = s.shadows === false ? 0 : 1;
      const sz = new Float32Array(pdata, 16, 2);
      sz[0] = ctx.activeRect.width;
      sz[1] = ctx.activeRect.height;
      d.queue.writeBuffer(buf, 0, pdata);
    },
    encode(encoder, ctx) {
      const s = o.settings?.(ctx.view.name) ?? DEFAULT_LIGHTING;
      const paramsBuf = paramsBufs.get(ctx.view.name);
      if (!s.enabled || !lightBuf || !paramsBuf) return;
      const camera = o.camera(ctx);
      if (!camera) return;
      const d = ctx.device;
      const scene = ctx.resources.texture(sceneName);
      const depth = ctx.resources.texture(depthName);
      const albedo = ctx.resources.texture(GBUFFER_ALBEDO);
      const normal = ctx.resources.texture(GBUFFER_NORMAL);
      if (!pipeline || format !== scene.format) {
        const module = d.createShaderModule({
          label: 'lighting',
          code: lightingWgsl(ambient, o.shadow),
        });
        layout0 = d.createBindGroupLayout({
          label: 'lighting',
          entries: [
            { binding: 0, visibility: 2, buffer: { type: 'uniform' } },
            { binding: 1, visibility: 2, texture: { sampleType: 'depth' } },
            { binding: 2, visibility: 2, texture: { sampleType: 'float' } },
            { binding: 3, visibility: 2, texture: { sampleType: 'float' } },
            { binding: 4, visibility: 2, buffer: { type: 'read-only-storage' } },
            { binding: 5, visibility: 2, buffer: { type: 'uniform' } },
          ],
        });
        layout1 = d.createBindGroupLayout({
          label: 'lighting ambient',
          entries: ambient.layoutEntries(),
        });
        layout2 = d.createBindGroupLayout({
          label: 'lighting shadow',
          entries: o.shadow?.layoutEntries() ?? [],
        });
        noShadowGroup = o.shadow
          ? null
          : d.createBindGroup({ label: 'lighting no shadow', layout: layout2, entries: [] });
        const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one', operation: 'add' };
        const keep: GPUBlendComponent = { srcFactor: 'zero', dstFactor: 'one', operation: 'add' };
        pipeline = d.createRenderPipeline({
          label: 'lighting',
          layout: d.createPipelineLayout({ bindGroupLayouts: [layout0, layout1, layout2] }),
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
            targets: [{ format: scene.format, blend: { color: add, alpha: keep } }],
          },
          primitive: { topology: 'triangle-list' },
        });
        format = scene.format;
        groups.clear();
      }
      const key = `${depth.version}/${albedo.version}/${normal.version}/${capacity}`;
      let g = groups.get(ctx.view.name);
      if (!g || g.key !== key || g.cam !== camera) {
        const group = d.createBindGroup({
          label: `lighting ${ctx.view.name}`,
          layout: layout0!,
          entries: [
            { binding: 0, resource: { buffer: camera } },
            { binding: 1, resource: depth.mip(0) },
            { binding: 2, resource: albedo.mip(0) },
            { binding: 3, resource: normal.mip(0) },
            { binding: 4, resource: { buffer: lightBuf } },
            { binding: 5, resource: { buffer: paramsBuf } },
          ],
        });
        g = { key, cam: camera, group };
        groups.set(ctx.view.name, g);
      }
      const pass = encoder.beginRenderPass({
        label: 'graph lighting',
        colorAttachments: [{ view: scene.mip(0), loadOp: 'load', storeOp: 'store' }],
      });
      setActiveViewport(pass, ctx.activeRect);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, g.group);
      pass.setBindGroup(1, ambient.bindGroup(d, layout1!));
      pass.setBindGroup(2, o.shadow ? o.shadow.bindGroup(d, layout2!) : noShadowGroup!);
      pass.draw(3);
      pass.end();
    },
    destroy() {
      release();
      ambient.destroy();
    },
  };
}
