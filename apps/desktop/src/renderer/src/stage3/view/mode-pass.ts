/**
 * The Scene view's mode pass (V402, `view-mode.ts`): Unlit, Buffer Visualization and Wireframe.
 * Queue `hud` (after `encode`, before the helper pass), Scene view only, writes the display-
 * referred `encoded` target directly:
 *
 * - Unlit: the G-buffer albedo over every lit pixel (discard elsewhere: the background / forward
 *   CG keep the normal image; the lighting pass was excluded, so nothing is double lit).
 * - Base Color / Normal / Roughness / Metallic / Depth / Velocity: the whole image is replaced by
 *   that channel as DATA (no tonemap, no OETF; Base Color is the stored sRGB, re-encoded from the
 *   sampled linear value). Normal = world normal x 0.5 + 0.5. Depth = view distance remapped
 *   (distance - near) / (far - near), 1 where nothing is drawn. Velocity = 0.5 + 10 x uv motion
 *   (r, g), b = 0.5. Roughness / Metallic = grey. Pixels that are not lit (empty / forward) are
 *   black (Depth: white, Velocity: 0.5).
 * - Wireframe: `encoded` is cleared and the triangle edges of the scene meshes (the mesh pass'
 *   own instance buffer) and the proxy boxes of the SDF objects are drawn as lines, no depth test.
 *   SDF surfaces themselves are not drawn (their raymarch is excluded): the proxy wire stands for
 *   them.
 * Mode 0 (Lit) records nothing. Plain data + functions.
 */
import {
  CAMERA_WGSL,
  GBUFFER_ALBEDO,
  GBUFFER_NORMAL,
  GBUFFER_VELOCITY,
  GBUFFER_WGSL,
  SRGB_WGSL,
} from '@render-riff/gpu-pass';
import type { GraphPass, PassContext } from '@render-riff/render-graph';
import type { SdfObjectInput, Stage3Inputs } from '@render-riff/render-graph/standard';
import { GRAPH_DEPTH, GRAPH_ENCODED } from '../../host/host-graph';
import type { CameraFrame } from '../camera/camera-rig';
import { CUBE_VERTEX_COUNT, CUBE_VERTEX_FLOATS, cubeVertices } from '../background/cube';
import { MESH_INSTANCE_BYTES, MESH_INSTANCE_FLOATS } from '../scene/mesh-instances';
import { MESH_VERTEX_WGSL } from '../scene/mesh-pass';
import { MODE_PASS_INDEX } from './view-mode';

export const MODE_PASS = 'scene-view-mode';
/** After `encode`; registered before the helper pass, so the helpers draw over the mode image. */
export const MODE_QUEUE = 'hud';

const FRAGMENT = 2;
/** Wire colours (display-referred sRGB, written as they are). */
const MESH_WIRE = [0.82, 0.84, 0.88] as const;
const SDF_WIRE = [0.35, 0.8, 1] as const;
const WIRE_BACKGROUND = { r: 0.07, g: 0.075, b: 0.085, a: 1 };

const M = MODE_PASS_INDEX;

export const MODE_WGSL = /* wgsl */ `
${CAMERA_WGSL}
${GBUFFER_WGSL}
${SRGB_WGSL}
struct ModeParams { mode: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var albedoTex: texture_2d<f32>;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var velocityTex: texture_2d<f32>;
@group(0) @binding(5) var<uniform> params: ModeParams;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let d = textureLoad(depthTex, px, 0);
  let a = textureLoad(albedoTex, px, 0);
  let lit = d < 1.0 && gbShadingId(a.a) == u32(SHADING_LIT);
  if (params.mode == ${M.unlit}u) {
    if (!lit) { discard; }
    return vec4f(linearToSrgb(a.rgb), 1.0);
  }
  var c = vec3f(0.0);
  if (params.mode == ${M.baseColor}u) {
    if (lit) { c = linearToSrgb(a.rgb); }
  } else if (params.mode == ${M.normal}u) {
    if (lit) { c = gbOctDecode(textureLoad(normalTex, px, 0).xy) * 0.5 + 0.5; }
  } else if (params.mode == ${M.roughness}u) {
    if (lit) { c = vec3f(textureLoad(normalTex, px, 0).z); }
  } else if (params.mode == ${M.metallic}u) {
    if (lit) { c = vec3f(textureLoad(normalTex, px, 0).w); }
  } else if (params.mode == ${M.depth}u) {
    if (d >= 1.0) { return vec4f(1.0, 1.0, 1.0, 1.0); }
    let size = vec2f(textureDimensions(depthTex));
    let ndc = vec2f(pos.x / size.x * 2.0 - 1.0, 1.0 - pos.y / size.y * 2.0);
    let w4 = cam.invViewProj * vec4f(ndc, d, 1.0);
    let world = w4.xyz / w4.w;
    let dist = -(cam.view * vec4f(world, 1.0)).z;
    let t = (dist - cam.nearFarSize.x) / max(cam.nearFarSize.y - cam.nearFarSize.x, 1e-4);
    c = vec3f(clamp(t, 0.0, 1.0));
  } else if (params.mode == ${M.velocity}u) {
    let v = textureLoad(velocityTex, px, 0).xy;
    c = vec3f(clamp(vec2f(0.5) + v * 10.0, vec2f(0.0), vec2f(1.0)), 0.5);
  }
  return vec4f(c, 1.0);
}
`;

/** Wire fragments: the mesh wire has one colour, the SDF proxy wire reads its instance colour. */
const WIRE_FRAGMENT_WGSL = /* wgsl */ `
@fragment fn fs_mesh() -> @location(0) vec4f {
  return vec4f(${MESH_WIRE.join(', ')}, 1.0);
}
@fragment fn fs_sdf(@location(2) color: vec3f) -> @location(0) vec4f {
  return vec4f(color, 1.0);
}
`;

/**
 * Line-list indices over the mesh pass' 36 triangle-list cube vertices: the three edges of each
 * triangle (a, a+1), (a+1, a+2), (a+2, a). Includes the face diagonals (they are triangle edges).
 */
export function cubeWireIndices(): Uint16Array<ArrayBuffer> {
  const out = new Uint16Array(CUBE_VERTEX_COUNT * 2);
  let k = 0;
  for (let a = 0; a < CUBE_VERTEX_COUNT; a += 3) {
    out[k++] = a;
    out[k++] = a + 1;
    out[k++] = a + 1;
    out[k++] = a + 2;
    out[k++] = a + 2;
    out[k++] = a;
  }
  return out;
}

/**
 * The SDF objects' proxy boxes as mesh-pass instances (unit cube -0.5..0.5 x model x 2 x
 * halfSize; colour = the wire colour). Same layout as `MESH_INSTANCE_FLOATS`.
 */
export function packSdfProxyInstances(list: readonly SdfObjectInput[]): Float32Array<ArrayBuffer> {
  const out = new Float32Array(list.length * MESH_INSTANCE_FLOATS);
  list.forEach((o, i) => {
    const at = i * MESH_INSTANCE_FLOATS;
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++) {
        const s = c < 3 ? 2 * o.halfSize[c]! : 1;
        out[at + c * 4 + r] = o.model[c * 4 + r]! * s;
      }
    out[at + 16] = SDF_WIRE[0];
    out[at + 17] = SDF_WIRE[1];
    out[at + 18] = SDF_WIRE[2];
    out[at + 19] = 1;
  });
  return out;
}

export type ModePassInputs = {
  /** Scene view name(s) the pass runs in. */
  views: readonly string[];
  /** MODE_PASS_INDEX (0 = Lit: nothing recorded). */
  mode(): number;
  /** Wireframe also draws the SDF proxy boxes. */
  wireSdf(): boolean;
  /** The mesh pass' instance buffer (null before the first upload) and instance count. */
  meshes(): { inst: GPUBuffer | null; count: number };
  /** The scene's SDF objects. */
  sdf(): readonly SdfObjectInput[];
};

type Ctx = PassContext<Stage3Inputs<CameraFrame> | null>;

export function createModePass(o: ModePassInputs): GraphPass<Stage3Inputs<CameraFrame> | null> {
  const s = {
    device: null as GPUDevice | null,
    params: null as GPUBuffer | null,
    layout: null as GPUBindGroupLayout | null,
    fill: new Map<GPUTextureFormat, GPURenderPipeline>(),
    wire: new Map<string, GPURenderPipeline>(),
    wireGroups: new Map<string, { cam: GPUBuffer; g: GPUBindGroup }>(),
    fillGroup: null as { key: string; cam: GPUBuffer; g: GPUBindGroup } | null,
    verts: null as GPUBuffer | null,
    indices: null as GPUBuffer | null,
    sdfInst: null as GPUBuffer | null,
    sdfCap: 0,
    sdfCount: 0,
    mode: 0,
    pdata: new Uint32Array(4),
  };
  const reset = (device: GPUDevice | null) => {
    s.params?.destroy();
    s.verts?.destroy();
    s.indices?.destroy();
    s.sdfInst?.destroy();
    s.params = s.verts = s.indices = s.sdfInst = null;
    s.layout = null;
    s.fill.clear();
    s.wire.clear();
    s.wireGroups.clear();
    s.fillGroup = null;
    s.sdfCap = 0;
    s.device = device;
  };

  const prepareWire = (device: GPUDevice) => {
    if (!s.verts) {
      const v = cubeVertices();
      s.verts = device.createBuffer({
        label: 'mode wire cube',
        size: v.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(s.verts, 0, v);
      const idx = cubeWireIndices();
      s.indices = device.createBuffer({
        label: 'mode wire indices',
        size: idx.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(s.indices, 0, idx);
    }
    const list = o.wireSdf() ? o.sdf() : [];
    s.sdfCount = list.length;
    if (list.length === 0) return;
    if (list.length > s.sdfCap || !s.sdfInst) {
      let cap = Math.max(16, s.sdfCap);
      while (cap < list.length) cap *= 2;
      s.sdfInst?.destroy();
      s.sdfInst = device.createBuffer({
        label: 'mode wire sdf proxies',
        size: cap * MESH_INSTANCE_BYTES,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      s.sdfCap = cap;
    }
    device.queue.writeBuffer(s.sdfInst, 0, packSdfProxyInstances(list));
  };

  const wirePipeline = (device: GPUDevice, format: GPUTextureFormat, entry: string) => {
    const key = `${format}/${entry}`;
    let p = s.wire.get(key);
    if (p) return p;
    const mod = device.createShaderModule({
      label: 'mode wire',
      code: MESH_VERTEX_WGSL + WIRE_FRAGMENT_WGSL,
    });
    p = device.createRenderPipeline({
      label: `mode wire ${entry}`,
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: CUBE_VERTEX_FLOATS * 4,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
          },
          {
            arrayStride: MESH_INSTANCE_BYTES,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 2, offset: 0, format: 'float32x4' },
              { shaderLocation: 3, offset: 16, format: 'float32x4' },
              { shaderLocation: 4, offset: 32, format: 'float32x4' },
              { shaderLocation: 5, offset: 48, format: 'float32x4' },
              { shaderLocation: 6, offset: 64, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: { module: mod, entryPoint: entry, targets: [{ format }] },
      primitive: { topology: 'line-list' },
    });
    s.wire.set(key, p);
    return p;
  };

  const drawWire = (
    encoder: GPUCommandEncoder,
    ctx: Ctx,
    cam: GPUBuffer,
    format: GPUTextureFormat,
    view: GPUTextureView,
  ) => {
    const device = ctx.device;
    const rp = encoder.beginRenderPass({
      label: 'scene view wireframe',
      colorAttachments: [{ view, loadOp: 'clear', clearValue: WIRE_BACKGROUND, storeOp: 'store' }],
    });
    const draw = (entry: string, inst: GPUBuffer, count: number) => {
      if (count <= 0) return;
      const pipeline = wirePipeline(device, format, entry);
      let g = s.wireGroups.get(entry);
      if (!g || g.cam !== cam) {
        g = {
          cam,
          g: device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: cam } }],
          }),
        };
        s.wireGroups.set(entry, g);
      }
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, g.g);
      rp.setVertexBuffer(0, s.verts!);
      rp.setVertexBuffer(1, inst);
      rp.setIndexBuffer(s.indices!, 'uint16');
      rp.drawIndexed(CUBE_VERTEX_COUNT * 2, count);
    };
    const m = o.meshes();
    if (m.inst) draw('fs_mesh', m.inst, m.count);
    if (s.sdfInst) draw('fs_sdf', s.sdfInst, s.sdfCount);
    rp.end();
  };

  const fillLayout = (device: GPUDevice) =>
    (s.layout ??= device.createBindGroupLayout({
      label: 'mode fill',
      entries: [
        { binding: 0, visibility: FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: FRAGMENT, buffer: { type: 'uniform' } },
      ],
    }));

  return {
    name: MODE_PASS,
    queue: MODE_QUEUE,
    reads: [GRAPH_DEPTH, GBUFFER_ALBEDO, GBUFFER_NORMAL, GBUFFER_VELOCITY, GRAPH_ENCODED],
    writes: [GRAPH_ENCODED],
    views: o.views,
    prepare(ctx: Ctx) {
      s.mode = o.mode();
      if (s.mode === M.none || !ctx.view.camera) return;
      const device = ctx.device;
      if (s.device !== device) reset(device);
      if (s.mode === M.wireframe) {
        prepareWire(device);
        return;
      }
      s.params ??= device.createBuffer({
        label: 'mode params',
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      s.pdata[0] = s.mode;
      device.queue.writeBuffer(s.params, 0, s.pdata);
    },
    encode(encoder, ctx: Ctx) {
      const cam = ctx.view.camera;
      if (s.mode === M.none || !cam) return;
      const device = ctx.device;
      const color = ctx.resources.texture(GRAPH_ENCODED);
      if (s.mode === M.wireframe) {
        if (!s.verts) return;
        drawWire(encoder, ctx, cam.cameraBuffer, color.format, color.mip(0));
        return;
      }
      if (!s.params) return;
      let pipeline = s.fill.get(color.format);
      if (!pipeline) {
        const mod = device.createShaderModule({ label: 'mode fill', code: MODE_WGSL });
        pipeline = device.createRenderPipeline({
          label: 'mode fill',
          layout: device.createPipelineLayout({ bindGroupLayouts: [fillLayout(device)] }),
          vertex: { module: mod, entryPoint: 'vs' },
          fragment: { module: mod, entryPoint: 'fs', targets: [{ format: color.format }] },
          primitive: { topology: 'triangle-list' },
        });
        s.fill.set(color.format, pipeline);
      }
      const depth = ctx.resources.texture(GRAPH_DEPTH);
      const albedo = ctx.resources.texture(GBUFFER_ALBEDO);
      const normal = ctx.resources.texture(GBUFFER_NORMAL);
      const velocity = ctx.resources.texture(GBUFFER_VELOCITY);
      const key = `${depth.version}/${albedo.version}/${normal.version}/${velocity.version}`;
      if (!s.fillGroup || s.fillGroup.key !== key || s.fillGroup.cam !== cam.cameraBuffer)
        s.fillGroup = {
          key,
          cam: cam.cameraBuffer,
          g: device.createBindGroup({
            label: 'mode fill',
            layout: fillLayout(device),
            entries: [
              { binding: 0, resource: { buffer: cam.cameraBuffer } },
              { binding: 1, resource: depth.mip(0) },
              { binding: 2, resource: albedo.mip(0) },
              { binding: 3, resource: normal.mip(0) },
              { binding: 4, resource: velocity.mip(0) },
              { binding: 5, resource: { buffer: s.params } },
            ],
          }),
        };
      const rp = encoder.beginRenderPass({
        label: 'scene view mode',
        colorAttachments: [{ view: color.mip(0), loadOp: 'load', storeOp: 'store' }],
      });
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, s.fillGroup.g);
      rp.draw(3);
      rp.end();
    },
    destroy() {
      reset(null);
    },
  };
}
