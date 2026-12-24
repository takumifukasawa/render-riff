/**
 * Scene mesh pass (SC02 instancing, T414 G-buffer): draws every `mesh` entity (kind `cube` /
 * `sphere` / `plane`, M1a) of the scene the output window renders (the scene mirror, SC01) in one
 * instanced draw per shape and material pipeline (gpu-pass `mesh-shapes.ts`: one vertex buffer,
 * instances sorted by shape, then pipeline, `firstInstance`; the shadow map: one per shape), slot `opaque`, into the stage-3 views' G-buffer (gpu-pass `gbuffer.ts`: `scene` = emissive,
 * albedo + shading id, oct normal + roughness + metallic, velocity) with depth `less` + write.
 * The full-screen deferred lighting (render-graph `standard/lighting.ts`) lights it later, so
 * the colour of a mesh pixel = emissive + lights + ambient. Game view and scene view
 * (`passes.add(pass, { scene: true })`): `prepare` (game view only, once per frame) syncs the
 * instances; both views encode with their camera.
 *
 * Instances (mesh-instances.ts): world matrix + linear colour, repacked only when the mirror's
 * revision changes and uploaded only then; the GPU buffer is reused and grows by doubling.
 *
 * Material (M1b): one 112 B `MeshMaterial` record per instance (colour, emissive, roughness /
 * metallic, 16 user floats; mesh-instances.ts packs it) in a read-only storage buffer, group 2
 * binding 0. The vertex stage hands the instance index on as `flat u32` (location 6), the built-in
 * fragment (`MESH_FRAGMENT_WGSL`) reads its record. This is the contract of the shader-compiler's
 * `fragmentMaterial` template (material.rs) too: M2b, a mesh whose material names a GLSL file is drawn
 * with that file's pipeline (`materials`, host/material-files.ts), with the built-in one until it
 * compiled once and during the panic bypass (the record keeps the values). The `surface()` live-coding slot (T414, template
 * `fragmentSurface`, decision 0011 #8) replaces only the fragment stage: its pipeline is built by
 * `buildSurfacePipeline` (same vertex module, layout and targets) through the user-fragment
 * revision protocol and handed in as `surface()`; it draws the meshes whose material has no GLSL
 * file, unless `bypassUser()` (panic
 * bypass skips user code: the built-in material draws, with the entity's values). That template
 * does not read the record: only the colour (`vColor`) reaches it, roughness / metallic / emissive
 * start from its defaults (it goes away in M2c). Velocity = camera motion only
 * (`prevViewProj`; per-instance previous matrices are not kept yet).
 * Bindings: group 0 = the Camera block (vertex + fragment), group 1 = the fragment `Frame`
 * uniform (render-graph `fragment-contract.ts`, `FRAGMENT_FRAME_BYTES` = 192 B: resolution, time, dt, ...),
 * group 2 = the material records (fragment).
 * T415 shadow caster: `drawShadow` draws the same instances depth-only (the vertex stage, no
 * fragment) into the shadow map with the light's Camera block (bind group cached per buffer).
 * Plain data + functions.
 */
import { CAMERA_WGSL } from '../camera/uniforms';
import type { FrameContext, FrameTargets, Pass } from '../pipeline/pass';
import {
  beginGBufferPass,
  beginShadowPass,
  drawMeshShapes,
  GBUFFER_WGSL,
  gbufferColorTargets,
  MESH_SHAPES,
  MESH_VERTEX_BYTES,
  meshShapeVertices,
  timelineClockOf,
  type ShadowTargets,
} from '@render-riff/gpu-pass';
import {
  FRAGMENT_ENTRY,
  FRAGMENT_FRAME_BYTES,
  FRAME_FLOAT_COUNT,
  writeFrameUniform,
} from '@render-riff/render-graph/standard';
import {
  createMeshInstances,
  MESH_INSTANCE_BYTES,
  MESH_MATERIAL_BYTES,
  syncMeshInstances,
  type MeshInstances,
  type MeshSceneSource,
} from './mesh-instances';
import type { MeshMaterialSource } from './mesh-material-source';

export const MESH_PASS = 'scene-meshes';

/** The G-buffer pass writes `scene` in this format and depth in this one (the stage-3 targets). */
export const MESH_SCENE_FORMAT: GPUTextureFormat = 'rgba16float';
export const MESH_DEPTH_FORMAT: GPUTextureFormat = 'depth32float';

/**
 * Vertex stage: @location(0) position, (1) normal (per vertex, inside -0.5..0.5; the
 * buffer's uv is not bound yet); (2..5)
 * model matrix columns, (6) linear colour (per instance). Outputs = the `surface` template's
 * varyings (crates/shader-compiler `surface_prelude`): 0 world position, 1 world normal,
 * 2 colour, 3 object position, 4 clip position, 5 clip position with the previous viewProj,
 * 6 (flat) the instance index = the instance's material record.
 */
export const MESH_VERTEX_WGSL = /* wgsl */ `
${CAMERA_WGSL}
@group(0) @binding(0) var<uniform> cam: Camera;

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) n: vec3f,
  @location(2) color: vec3f,
  @location(3) object: vec3f,
  @location(4) clip: vec4f,
  @location(5) prevClip: vec4f,
  @location(6) @interpolate(flat) instance: u32,
};

@vertex fn vs(
  @location(0) p: vec3f, @location(1) n: vec3f,
  @location(2) m0: vec4f, @location(3) m1: vec4f, @location(4) m2: vec4f, @location(5) m3: vec4f,
  @location(6) color: vec4f,
  @builtin(instance_index) instance: u32,
) -> Out {
  let model = mat4x4f(m0, m1, m2, m3);
  let world = model * vec4f(p, 1.0);
  var o: Out;
  o.pos = cam.viewProj * world;
  o.clip = o.pos;
  o.prevClip = cam.prevViewProj * world;
  o.world = world.xyz;
  o.object = p;
  // det x the inverse transpose of the 3x3 part (only the direction matters). A mirrored mesh
  // (det < 0) gets the inward normal here on purpose: its winding is flipped too, so its outside is
  // back-facing and every fragment (built-in and templates) negates the normal once.
  let c0 = m0.xyz;
  let c1 = m1.xyz;
  let c2 = m2.xyz;
  o.n = mat3x3f(cross(c1, c2), cross(c2, c0), cross(c0, c1)) * n;
  o.color = color.rgb;
  o.instance = instance; // counts from the draw's firstInstance
  return o;
}
`;

/**
 * The built-in material: the instance's record as it is. With the default values it equals what the
 * default `surface()` text compiles to (e2e compares them).
 */
export const MESH_FRAGMENT_WGSL = /* wgsl */ `
${GBUFFER_WGSL}
struct MeshMaterial {
  color: vec4f,    // linear, w = 1
  emissive: vec4f, // linear, w = 0
  rm: vec4f,       // x = roughness, y = metallic
  user: array<vec4f, 4>,
};
@group(2) @binding(0) var<storage, read> materials: array<MeshMaterial>;
@fragment fn ${FRAGMENT_ENTRY}(
  @location(0) world: vec3f, @location(1) n: vec3f, @location(2) color: vec3f,
  @location(3) object: vec3f, @location(4) clip: vec4f, @location(5) prevClip: vec4f,
  @location(6) @interpolate(flat) instance: u32,
  @builtin(front_facing) front: bool,
) -> GBufferOut {
  let nn = normalize(select(-n, n, front));
  let m = materials[instance];
  return gbufferLit(m.color.rgb, nn, m.rm.x, m.rm.y, m.emissive.rgb, gbufferVelocity(clip, prevClip));
}
`;

const VERTEX = 1;
const FRAGMENT = 2;

interface MeshShared {
  camLayout: GPUBindGroupLayout;
  frameLayout: GPUBindGroupLayout;
  materialLayout: GPUBindGroupLayout;
  layout: GPUPipelineLayout;
  vertex: GPUShaderModule;
}

const sharedByDevice = new WeakMap<GPUDevice, MeshShared>();

/** Per-device layout + vertex module (the built-in pipeline and every surface slot share them). */
export function meshShared(device: GPUDevice): MeshShared {
  let s = sharedByDevice.get(device);
  if (s) return s;
  const camLayout = device.createBindGroupLayout({
    label: 'scene meshes: camera',
    entries: [{ binding: 0, visibility: VERTEX | FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const frameLayout = device.createBindGroupLayout({
    label: 'scene meshes: frame',
    entries: [{ binding: 0, visibility: FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const materialLayout = device.createBindGroupLayout({
    label: 'scene meshes: materials',
    entries: [{ binding: 0, visibility: FRAGMENT, buffer: { type: 'read-only-storage' } }],
  });
  s = {
    camLayout,
    frameLayout,
    materialLayout,
    layout: device.createPipelineLayout({
      label: 'scene meshes',
      bindGroupLayouts: [camLayout, frameLayout, materialLayout],
    }),
    vertex: device.createShaderModule({ label: 'scene meshes vs', code: MESH_VERTEX_WGSL }),
  };
  sharedByDevice.set(device, s);
  return s;
}

function meshPipelineDescriptor(
  device: GPUDevice,
  fragment: GPUShaderModule,
  label: string,
): GPURenderPipelineDescriptor {
  const s = meshShared(device);
  return {
    label,
    layout: s.layout,
    vertex: {
      module: s.vertex,
      entryPoint: 'vs',
      buffers: [
        {
          arrayStride: MESH_VERTEX_BYTES,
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
    fragment: {
      module: fragment,
      entryPoint: FRAGMENT_ENTRY,
      targets: gbufferColorTargets(MESH_SCENE_FORMAT),
    },
    // no culling: a mirrored (negative-scale) instance flips the winding
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: MESH_DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  };
}

/** The `surface()` slot's pipeline builder (user-fragment `build` option). */
export function buildSurfacePipeline(
  device: GPUDevice,
  fragment: GPUShaderModule,
): Promise<GPURenderPipeline> {
  return device.createRenderPipelineAsync(meshPipelineDescriptor(device, fragment, 'surface slot'));
}

/** M2b: a material file's pipeline builder (template `fragmentMaterial`): the same layout. */
export function buildMaterialPipeline(
  device: GPUDevice,
  fragment: GPUShaderModule,
): Promise<GPURenderPipeline> {
  return device.createRenderPipelineAsync(meshPipelineDescriptor(device, fragment, 'material'));
}

export interface MeshPassOptions {
  /** The scene to draw (the output's scene mirror); null = nothing. Read once per frame. */
  scene: () => MeshSceneSource | null;
  /** The applied `surface()` pipeline on `device` (null = the built-in material). */
  surface?: (device: GPUDevice) => GPURenderPipeline | null;
  /** M2b: the material files; absent = every mesh has the built-in material. */
  materials?: MeshMaterialSource | undefined;
  /** Panic bypass: user code is skipped (the built-in material draws). */
  bypassUser?: () => boolean;
}

export interface MeshPassStats {
  /** Instances drawn per view. */
  count: number;
  /** Times the instances were repacked (scene revision changes). */
  rebuilds: number;
  /** Times the instance buffer was written. */
  uploads: number;
  /** Instance capacity of the GPU buffer. */
  capacity: number;
  /** The last draw used the user's `surface()` pipeline. */
  userSurface: boolean;
  /** Draw calls of the last view, and the pipeline changes between them (first one included). */
  draws: number;
  pipelines: number;
}

export type MeshPass = Pass & {
  readonly name: typeof MESH_PASS;
  readonly slot: 'opaque';
  readonly instances: MeshInstances;
  device: GPUDevice | null;
  pipeline: GPURenderPipeline | null;
  verts: GPUBuffer | null;
  inst: GPUBuffer | null;
  /** The material records, one per instance, and their bind group (replaced with the buffer). */
  materials: GPUBuffer | null;
  materialBind: GPUBindGroup | null;
  frameBuf: GPUBuffer | null;
  frameBind: GPUBindGroup | null;
  readonly frameData: Float32Array<ArrayBuffer>;
  /** Instances the GPU buffers hold. */
  capacity: number;
  /** `instances.version` last uploaded (-1: nothing). */
  uploaded: number;
  uploads: number;
  bind: GPUBindGroup | null;
  bindCamera: GPUBuffer | null;
  userSurface: boolean;
  draws: number;
  pipelines: number;
  /** T415: depth-only pipeline + the light camera's bind group. */
  shadowPipeline: { format: GPUTextureFormat; pipeline: GPURenderPipeline } | null;
  shadowBind: { camera: GPUBuffer; group: GPUBindGroup } | null;
  /** Times `drawShadow` drew instances. */
  shadowDraws: number;
  readonly o: MeshPassOptions;
  prepare(ctx: FrameContext): void;
  encode(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void;
  drawShadow(encoder: GPUCommandEncoder, targets: ShadowTargets, ctx: FrameContext): void;
  destroy(): void;
};

export function createMeshPass(o: MeshPassOptions): MeshPass {
  const self: MeshPass = {
    name: MESH_PASS,
    slot: 'opaque',
    instances: createMeshInstances(),
    device: null,
    pipeline: null,
    verts: null,
    inst: null,
    materials: null,
    materialBind: null,
    frameBuf: null,
    frameBind: null,
    frameData: new Float32Array(FRAME_FLOAT_COUNT),
    capacity: 0,
    uploaded: -1,
    uploads: 0,
    bind: null,
    bindCamera: null,
    userSurface: false,
    draws: 0,
    pipelines: 0,
    shadowPipeline: null,
    shadowBind: null,
    shadowDraws: 0,
    o,
    prepare: (ctx) => prepareMeshPass(self, ctx),
    encode: (encoder, targets, ctx) => encodeMeshPass(self, encoder, targets, ctx),
    drawShadow: (encoder, targets, ctx) => drawShadowMeshPass(self, encoder, targets, ctx),
    destroy: () => destroyMeshPass(self),
  };
  return self;
}

export function statsMeshPass(self: MeshPass): MeshPassStats {
  return {
    count: self.instances.count,
    rebuilds: self.instances.rebuilds,
    uploads: self.uploads,
    capacity: self.capacity,
    userSurface: self.userSurface,
    draws: self.draws,
    pipelines: self.pipelines,
  };
}

export function prepareMeshPass(self: MeshPass, ctx: FrameContext): void {
  const { device } = ctx;
  if (self.device !== device) {
    destroyMeshPass(self);
    self.device = device;
    const v = meshShapeVertices();
    self.verts = device.createBuffer({
      label: 'scene meshes: shapes',
      size: v.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(self.verts, 0, v);
    self.frameBuf = device.createBuffer({
      label: 'scene meshes: frame',
      size: FRAGMENT_FRAME_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    self.frameBind = device.createBindGroup({
      label: 'scene meshes: frame',
      layout: meshShared(device).frameLayout,
      entries: [{ binding: 0, resource: { buffer: self.frameBuf } }],
    });
  }
  if (ctx.colorFormat !== MESH_SCENE_FORMAT || ctx.depthFormat !== MESH_DEPTH_FORMAT)
    throw new Error(
      `scene meshes: targets ${ctx.colorFormat}/${ctx.depthFormat}, want ${MESH_SCENE_FORMAT}/${MESH_DEPTH_FORMAT}`,
    );
  if (!self.pipeline) {
    const module = device.createShaderModule({
      label: 'scene meshes material',
      code: MESH_FRAGMENT_WGSL,
    });
    self.pipeline = device.createRenderPipeline(
      meshPipelineDescriptor(device, module, 'scene meshes'),
    );
  }
  if (!self.bind || self.bindCamera !== ctx.cameraBuffer) {
    self.bind = device.createBindGroup({
      label: 'scene meshes: camera',
      layout: meshShared(device).camLayout,
      entries: [{ binding: 0, resource: { buffer: ctx.cameraBuffer } }],
    });
    self.bindCamera = ctx.cameraBuffer;
  }
  writeFrameUniform(self.frameData, {
    width: ctx.cam.outputWidth,
    height: ctx.cam.outputHeight,
    time: ctx.time,
    dt: ctx.dt,
    timeline: timelineClockOf(ctx),
    params: [],
  });
  device.queue.writeBuffer(self.frameBuf!, 0, self.frameData);
  syncMeshInstances(self.instances, self.o.scene(), self.o.materials);
  uploadMeshPass(self, device);
}

/** Write the instances when they changed (grow the buffers by doubling when they do not fit). */
function uploadMeshPass(self: MeshPass, device: GPUDevice): void {
  const m = self.instances;
  if (self.uploaded === m.version) return;
  if (m.count > self.capacity || !self.inst) {
    let cap = Math.max(16, self.capacity);
    while (cap < m.count) cap *= 2;
    self.inst?.destroy();
    self.inst = device.createBuffer({
      label: 'scene meshes: instances',
      size: cap * MESH_INSTANCE_BYTES,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    self.materials?.destroy();
    self.materials = device.createBuffer({
      label: 'scene meshes: materials',
      size: cap * MESH_MATERIAL_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    self.materialBind = device.createBindGroup({
      label: 'scene meshes: materials',
      layout: meshShared(device).materialLayout,
      entries: [{ binding: 0, resource: { buffer: self.materials } }],
    });
    self.capacity = cap;
  }
  if (m.count > 0) {
    device.queue.writeBuffer(self.inst, 0, m.data, 0, m.count * (MESH_INSTANCE_BYTES / 4));
    device.queue.writeBuffer(
      self.materials!,
      0,
      m.materials,
      0,
      m.count * (MESH_MATERIAL_BYTES / 4),
    );
    self.uploads++;
  }
  self.uploaded = m.version;
}

export function encodeMeshPass(
  self: MeshPass,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  ctx: FrameContext,
): void {
  const n = Math.min(self.instances.count, self.capacity);
  if (n === 0 || !self.pipeline || !self.bind || !self.inst || !self.verts || !self.frameBind)
    return;
  const bypass = self.o.bypassUser?.() ?? false;
  const surface = bypass ? null : (self.o.surface?.(ctx.device) ?? null);
  self.userSurface = surface !== null;
  const rp = beginGBufferPass(encoder, targets, 'scene meshes');
  rp.setBindGroup(0, self.bind);
  rp.setBindGroup(1, self.frameBind);
  rp.setBindGroup(2, self.materialBind);
  rp.setVertexBuffer(0, self.verts);
  rp.setVertexBuffer(1, self.inst);
  let bound: GPURenderPipeline | null = null;
  self.draws = 0;
  self.pipelines = 0;
  for (const d of self.instances.draws) {
    if (d.first >= self.capacity) continue;
    const own =
      d.shader === null
        ? surface
        : bypass
          ? null
          : (self.o.materials?.pipeline(d.shader, ctx.device) ?? null);
    const pipeline = own ?? self.pipeline;
    if (pipeline !== bound) {
      rp.setPipeline(pipeline);
      bound = pipeline;
      self.pipelines++;
    }
    const s = MESH_SHAPES[d.shape];
    rp.draw(s.count, Math.min(d.count, self.capacity - d.first), s.first, d.first);
    self.draws++;
  }
  rp.end();
}

/** T415 shadow caster: the instances depth-only into the shadow map, light camera = ctx's. */
export function drawShadowMeshPass(
  self: MeshPass,
  encoder: GPUCommandEncoder,
  targets: ShadowTargets,
  ctx: FrameContext,
): void {
  const n = Math.min(self.instances.count, self.capacity);
  const device = self.device;
  if (n === 0 || !device || device !== ctx.device || !self.inst || !self.verts || !self.frameBind)
    return;
  const s = meshShared(device);
  if (self.shadowPipeline?.format !== targets.depthFormat) {
    const d = meshPipelineDescriptor(device, s.vertex, 'scene meshes shadow');
    self.shadowPipeline = {
      format: targets.depthFormat,
      pipeline: device.createRenderPipeline({
        ...d,
        fragment: undefined,
        depthStencil: {
          format: targets.depthFormat,
          depthWriteEnabled: true,
          depthCompare: 'less',
        },
      }),
    };
  }
  if (self.shadowBind?.camera !== ctx.cameraBuffer) {
    self.shadowBind = {
      camera: ctx.cameraBuffer,
      group: device.createBindGroup({
        label: 'scene meshes: shadow camera',
        layout: s.camLayout,
        entries: [{ binding: 0, resource: { buffer: ctx.cameraBuffer } }],
      }),
    };
  }
  const rp = beginShadowPass(encoder, targets, 'scene meshes shadow');
  rp.setPipeline(self.shadowPipeline.pipeline);
  rp.setBindGroup(0, self.shadowBind.group);
  rp.setBindGroup(1, self.frameBind);
  rp.setBindGroup(2, self.materialBind);
  rp.setVertexBuffer(0, self.verts);
  rp.setVertexBuffer(1, self.inst);
  drawMeshShapes(rp, self.instances.ranges, self.capacity);
  rp.end();
  self.shadowDraws++;
}

export function destroyMeshPass(self: MeshPass): void {
  self.verts?.destroy();
  self.inst?.destroy();
  self.materials?.destroy();
  self.frameBuf?.destroy();
  self.verts = null;
  self.inst = null;
  self.materials = null;
  self.materialBind = null;
  self.frameBuf = null;
  self.frameBind = null;
  self.capacity = 0;
  self.uploaded = -1;
  self.pipeline = null;
  self.bind = null;
  self.bindCamera = null;
  self.shadowPipeline = null;
  self.shadowBind = null;
  self.device = null;
}
