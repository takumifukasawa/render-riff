/**
 * The selection outline (SV02e, decision 0018 addendum "SV02 look and rollout", SV02-Q3: a
 * shape-following orange outline, Unity / UE-like).
 * Drawn by the helper pass (helper-pass.ts) in the Scene view only, after the helper lines and
 * before the icons and the gizmo (so it sits under both):
 *
 * 1. mask: the selected meshes (their shape x world matrix, the mesh pass's own vertices and
 *    vertex math)
 *    and the selected SDF objects (their `map(p)` raymarch, depth-only, through the render-graph
 *    hook `drawDepthSdfPass`) are drawn with the Scene view's camera into a depth32float mask of
 *    their own (cleared to 1 = nothing selected there);
 * 2. edge: one full-screen pass over `encoded` reads the mask and the view's `depth`: a pixel
 *    within `outlineRadiusPx` of a selected pixel but not on one gets the selection colour; full
 *    strength next to a visible selected pixel (mask depth <= scene depth), faint next to a
 *    selected pixel that something else hides.
 *
 * Shape-less actors (lights, cameras, particles, grids, capture sources) are not in the mask:
 * their icon / helper highlight marks the selection. Nothing selected (or Gizmos off) = no pass
 * recorded at all. Plain data + functions.
 */
import {
  CAMERA_WGSL,
  drawMeshShapes,
  MESH_SHAPE_IDS,
  MESH_VERTEX_BYTES,
  meshShapeOf,
  meshShapeVertices,
  type MeshShapeId,
  type MeshShapeRange,
} from '@render-riff/gpu-pass';
import type { TextureHandle } from '@render-riff/render-graph';
import type { SdfObjectInput } from '@render-riff/render-graph/standard';
import { componentEnabled, findByPrimary, worldMatrices, type Scene } from '@render-riff/scene';
import type { MeshSceneSource } from '../scene/mesh-instances';
import { rgbaOf } from './editor-palette';

/** The mask's depth format (the SDF hook draws with the shadow twins: depth32float). */
export const OUTLINE_MASK_FORMAT: GPUTextureFormat = 'depth32float';
/** Outline width in CSS px (scaled by the picture's render px per CSS px). */
export const OUTLINE_WIDTH_CSS = 2;
/** The occluded part's strength (alpha of the selection colour). */
export const OUTLINE_FAINT = 0.3;

/** What the mask draws this frame. */
export type SelectionOutlineShapes = {
  /** Selected meshes' world matrices (column-major, 16 floats each), sorted by shape. */
  models: Float32Array<ArrayBuffer>;
  meshes: number;
  /** M1a: the matrices of each shape. */
  ranges: readonly MeshShapeRange[];
  /** The SDF pass inputs of the selected SDF objects (by identity). */
  sdf: Set<SdfObjectInput>;
};

export const EMPTY_OUTLINE_SHAPES: SelectionOutlineShapes = {
  models: new Float32Array(0),
  meshes: 0,
  ranges: [],
  sdf: new Set(),
};

/** Mask radius in render px for a picture with `pxPerCss` render px per CSS px. */
export function outlineRadiusPx(pxPerCss: number): number {
  return Math.min(6, Math.max(1, Math.round(OUTLINE_WIDTH_CSS * pxPerCss)));
}

function sdfIdsOf(out: string[], scene: Scene): void {
  const found = findByPrimary(scene, 'sdf');
  if (found.length === 0) return;
  const world = worldMatrices(scene);
  for (const { entity, data } of found) {
    if (!componentEnabled(data)) continue;
    if (!world.has(entity.id)) continue;
    out.push(entity.id);
  }
}

/**
 * The entity id of each SDF objects list entry (stage3/scene/sdf-objects.ts builds the list with
 * the same walk: enabled `sdf` actors with a world matrix, authored layer then runtime).
 */
export function sdfEntityIds(src: MeshSceneSource): string[] {
  const out: string[] = [];
  sdfIdsOf(out, src.scene);
  sdfIdsOf(out, src.runtime);
  return out;
}

/** The selected meshes and SDF objects of `src` (`sdfList` = the SDF pass's objects list). */
export function selectionOutlineShapes(
  src: MeshSceneSource | null,
  selected: readonly string[],
  sdfList: readonly SdfObjectInput[],
): SelectionOutlineShapes {
  if (!src || selected.length === 0) return EMPTY_OUTLINE_SHAPES;
  const want = new Set(selected);
  const byShape: Record<MeshShapeId, number[]> = { cube: [], sphere: [], plane: [] };
  for (const scene of [src.scene, src.runtime]) {
    const meshes = findByPrimary(scene, 'mesh');
    if (meshes.length === 0) continue;
    let world: ReturnType<typeof worldMatrices> | null = null;
    for (const { entity, data } of meshes) {
      // V604: a Mesh switched off is not drawn, so it has no outline
      if (!want.has(entity.id) || !componentEnabled(data)) continue;
      world ??= worldMatrices(scene);
      const w = world.get(entity.id);
      if (w) byShape[meshShapeOf(data.kind)].push(...w);
    }
  }
  const sdf = new Set<SdfObjectInput>();
  if (sdfList.length > 0) {
    const ids = sdfEntityIds(src);
    if (ids.length === sdfList.length)
      ids.forEach((id, k) => {
        if (want.has(id)) sdf.add(sdfList[k]!);
      });
  }
  const models: number[] = [];
  const ranges: MeshShapeRange[] = [];
  for (const shape of MESH_SHAPE_IDS) {
    const m = byShape[shape];
    if (m.length === 0) continue;
    ranges.push({ shape, first: models.length / 16, count: m.length / 16 });
    for (const x of m) models.push(x);
  }
  if (models.length === 0 && sdf.size === 0) return EMPTY_OUTLINE_SHAPES;
  return { models: new Float32Array(models), meshes: models.length / 16, ranges, sdf };
}

/** The mask: each selected mesh's shape, depth only. */
export const OUTLINE_MASK_WGSL = /* wgsl */ `
${CAMERA_WGSL}
@group(0) @binding(0) var<uniform> cam: Camera;

@vertex fn vs(
  @location(0) p: vec3f,
  @location(1) m0: vec4f,
  @location(2) m1: vec4f,
  @location(3) m2: vec4f,
  @location(4) m3: vec4f,
) -> @builtin(position) vec4f {
  let model = mat4x4f(m0, m1, m2, m3);
  return cam.viewProj * (model * vec4f(p, 1.0));
}
`;

/** The edge: selection colour around the mask, faint where the selected shape is hidden. */
export const OUTLINE_EDGE_WGSL = /* wgsl */ `
struct OutlineParams { color: vec4f, radius: f32, faint: f32, pad0: f32, pad1: f32 };
@group(0) @binding(0) var maskDepth: texture_depth_2d;
@group(0) @binding(1) var sceneDepth: texture_depth_2d;
@group(0) @binding(2) var<uniform> params: OutlineParams;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

// 0 = not selected, 1 = selected but hidden, 2 = selected and visible
fn state(px: vec2i, size: vec2i) -> i32 {
  let q = clamp(px, vec2i(0), size - vec2i(1));
  let m = textureLoad(maskDepth, q, 0);
  if (m >= 1.0) {
    return 0;
  }
  if (m <= textureLoad(sceneDepth, q, 0) + 2e-7) {
    return 2;
  }
  return 1;
}

@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(maskDepth));
  let px = vec2i(at.xy);
  let c = state(px, size);
  if (c == 2) {
    discard;
  }
  let r = i32(params.radius);
  let r2 = f32(r * r) + f32(r);
  var best = 0;
  for (var dy = -r; dy <= r; dy++) {
    for (var dx = -r; dx <= r; dx++) {
      if (f32(dx * dx + dy * dy) > r2) {
        continue;
      }
      best = max(best, state(px + vec2i(dx, dy), size));
    }
  }
  // next to a visible selected pixel: full; around the hidden part (outside the shape): faint
  var a = 0.0;
  if (best == 2) {
    a = 1.0;
  } else if (best == 1 && c == 0) {
    a = params.faint;
  }
  if (a <= 0.0) {
    discard;
  }
  return vec4f(params.color.rgb * a, a);
}
`;

const BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

/** GPU state of the outline on one device (owned by the helper pass). */
export type OutlineGpu = {
  device: GPUDevice;
  verts: GPUBuffer;
  models: GPUBuffer | null;
  ranges: readonly MeshShapeRange[];
  params: GPUBuffer;
  mask: GPUTexture | null;
  maskPipeline: GPURenderPipeline | null;
  edge: Map<GPUTextureFormat, GPURenderPipeline>;
  camBind: { buf: GPUBuffer; group: GPUBindGroup } | null;
};

export function createOutlineGpu(device: GPUDevice): OutlineGpu {
  const table = meshShapeVertices();
  const verts = device.createBuffer({
    label: 'selection outline shapes',
    size: table.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(verts, 0, table);
  const params = device.createBuffer({
    label: 'selection outline params',
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  return {
    device,
    verts,
    models: null,
    ranges: [],
    params,
    mask: null,
    maskPipeline: null,
    edge: new Map(),
    camBind: null,
  };
}

export function destroyOutlineGpu(g: OutlineGpu | null): void {
  g?.verts.destroy();
  g?.models?.destroy();
  g?.params.destroy();
  g?.mask?.destroy();
}

/** Free the mask (the size of the picture); the next frame that draws an outline makes it again. */
export function releaseOutlineMask(g: OutlineGpu | null): void {
  g?.mask?.destroy();
  if (g) g.mask = null;
}

/** Upload this frame's selected mesh matrices and the edge parameters. */
export function prepareOutlineGpu(
  g: OutlineGpu,
  shapes: SelectionOutlineShapes,
  pxPerCss: number,
): void {
  g.ranges = shapes.ranges;
  if (shapes.meshes > 0) {
    if (!g.models || g.models.size < shapes.models.byteLength) {
      g.models?.destroy();
      g.models = g.device.createBuffer({
        label: 'selection outline models',
        size: Math.max(64 * 4, shapes.models.byteLength * 2),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    g.device.queue.writeBuffer(g.models, 0, shapes.models);
  }
  const [r, gr, b] = rgbaOf('selection');
  g.device.queue.writeBuffer(
    g.params,
    0,
    new Float32Array([r, gr, b, 1, outlineRadiusPx(pxPerCss), OUTLINE_FAINT, 0, 0]),
  );
}

function maskPipelineOf(g: OutlineGpu): GPURenderPipeline {
  if (g.maskPipeline) return g.maskPipeline;
  const mod = g.device.createShaderModule({ label: 'selection mask', code: OUTLINE_MASK_WGSL });
  g.maskPipeline = g.device.createRenderPipeline({
    label: 'selection mask',
    layout: 'auto',
    vertex: {
      module: mod,
      entryPoint: 'vs',
      buffers: [
        {
          arrayStride: MESH_VERTEX_BYTES,
          attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
        },
        {
          arrayStride: 64,
          stepMode: 'instance',
          attributes: [1, 2, 3, 4].map((k) => ({
            shaderLocation: k,
            offset: (k - 1) * 16,
            format: 'float32x4' as const,
          })),
        },
      ],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: OUTLINE_MASK_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  });
  return g.maskPipeline;
}

function edgePipelineOf(g: OutlineGpu, format: GPUTextureFormat): GPURenderPipeline {
  let p = g.edge.get(format);
  if (p) return p;
  const mod = g.device.createShaderModule({ label: 'selection outline', code: OUTLINE_EDGE_WGSL });
  p = g.device.createRenderPipeline({
    label: 'selection outline',
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vs' },
    fragment: { module: mod, entryPoint: 'fs', targets: [{ format, blend: BLEND }] },
    primitive: { topology: 'triangle-list' },
  });
  g.edge.set(format, p);
  return p;
}

/**
 * Record the mask and the edge (only call with something selected). `drawSdf` adds the selected
 * SDF objects to the open mask pass (render-graph `drawDepthSdfPass`).
 */
export function encodeOutlineGpu(
  g: OutlineGpu,
  encoder: GPUCommandEncoder,
  o: {
    camera: GPUBuffer;
    color: TextureHandle;
    depth: TextureHandle;
    drawSdf: (rp: GPURenderPassEncoder) => number;
  },
): void {
  const w = Math.max(1, o.color.width);
  const h = Math.max(1, o.color.height);
  if (!g.mask || g.mask.width !== w || g.mask.height !== h) {
    g.mask?.destroy();
    g.mask = g.device.createTexture({
      label: 'selection mask',
      size: [w, h],
      format: OUTLINE_MASK_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
  }
  const rp = encoder.beginRenderPass({
    label: 'selection mask',
    colorAttachments: [],
    depthStencilAttachment: {
      view: g.mask.createView(),
      depthClearValue: 1,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    },
  });
  if (g.ranges.length > 0 && g.models) {
    const p = maskPipelineOf(g);
    if (!g.camBind || g.camBind.buf !== o.camera)
      g.camBind = {
        buf: o.camera,
        group: g.device.createBindGroup({
          label: 'selection mask camera',
          layout: p.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: o.camera } }],
        }),
      };
    rp.setPipeline(p);
    rp.setBindGroup(0, g.camBind.group);
    rp.setVertexBuffer(0, g.verts);
    rp.setVertexBuffer(1, g.models);
    drawMeshShapes(rp, g.ranges);
  }
  o.drawSdf(rp);
  rp.end();
  const p = edgePipelineOf(g, o.color.format);
  const bind = g.device.createBindGroup({
    label: 'selection outline',
    layout: p.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: g.mask.createView() },
      { binding: 1, resource: o.depth.mip(0) },
      { binding: 2, resource: { buffer: g.params } },
    ],
  });
  const ep = encoder.beginRenderPass({
    label: 'selection outline',
    colorAttachments: [{ view: o.color.mip(0), loadOp: 'load', storeOp: 'store' }],
  });
  ep.setPipeline(p);
  ep.setBindGroup(0, bind);
  ep.draw(3);
  ep.end();
}
