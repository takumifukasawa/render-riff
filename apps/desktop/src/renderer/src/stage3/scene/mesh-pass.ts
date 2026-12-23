/**
 * Scene mesh pass (SC02 instancing, T414 G-buffer): draws every `mesh` entity (kind `cube` /
 * `sphere` / `plane`, M1a) of the scene the output window renders (the scene mirror, SC01) in one
 * instanced draw per shape (gpu-pass `mesh-shapes.ts`: one vertex buffer, instances sorted by shape,
 * `firstInstance`), slot `opaque`, into the stage-3 views' G-buffer (gpu-pass `gbuffer.ts`: `scene` = emissive,
 * albedo + shading id, oct normal + roughness + metallic, velocity) with depth `less` + write.
 * The full-screen deferred lighting (render-graph `standard/lighting.ts`) lights it later, so
 * the colour of a mesh pixel = emissive + lights + ambient. Game view and scene view
 * (`passes.add(pass, { scene: true })`): `prepare` (game view only, once per frame) syncs the
 * instances; both views encode with their camera.
 *
 * Instances (mesh-instances.ts): world matrix + linear colour, repacked only when the mirror's
 * revision changes and uploaded only then; the GPU buffer is reused and grows by doubling.
 *
 * Material: the built-in fragment (`MESH_FRAGMENT_WGSL`) writes the mesh colour as albedo,
 * roughness 0.5, metallic 0, no emissive. The `surface()` live-coding slot (T414, template
 * `fragmentSurface`, decision 0011 #8) replaces only the fragment stage: its pipeline is built by
 * `buildSurfacePipeline` (same vertex module, layout and targets) through the user-fragment
 * revision protocol and handed in as `surface()`; it is used unless `bypassUser()` (panic
 * bypass skips user code: the built-in material draws). Velocity = camera motion only
 * (`prevViewProj`; per-instance previous matrices are not kept yet).
 * Bindings: group 0 = the Camera block (vertex + fragment), group 1 = the fragment `Frame`
 * uniform (render-graph `fragment-contract.ts`, `FRAGMENT_FRAME_BYTES` = 192 B: resolution, time, dt, ...).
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
  MESH_VERTEX_BYTES,
  meshShapeVertices,
  timelineClockOf,
  type ShadowTargets,
} from '@render-riff/gpu-pass';
import {
  FRAGMENT_ENTRY,
  FRAGMENT_FRAME_BYTES,
  FRAME_FLOAT_COUNT,
  SURFACE_DEFAULT_METALLIC,
  SURFACE_DEFAULT_ROUGHNESS,
  writeFrameUniform,
} from '@render-riff/render-graph/standard';
import {
  createMeshInstances,
  MESH_INSTANCE_BYTES,
  syncMeshInstances,
  type MeshInstances,
  type MeshSceneSource,
} from './mesh-instances';

export const MESH_PASS = 'scene-meshes';

/** The G-buffer pass writes `scene` in this format and depth in this one (the stage-3 targets). */
export const MESH_SCENE_FORMAT: GPUTextureFormat = 'rgba16float';
export const MESH_DEPTH_FORMAT: GPUTextureFormat = 'depth32float';

/**
 * Vertex stage: @location(0) position, (1) normal (per vertex, inside -0.5..0.5; the
 * buffer's uv is not bound yet); (2..5)
 * model matrix columns, (6) linear colour (per instance). Outputs = the `surface` template's
 * varyings (crates/shader-compiler `surface_prelude`): 0 world position, 1 world normal,
 * 2 colour, 3 object position, 4 clip position, 5 clip position with the previous viewProj.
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
};

@vertex fn vs(
  @location(0) p: vec3f, @location(1) n: vec3f,
  @location(2) m0: vec4f, @location(3) m1: vec4f, @location(4) m2: vec4f, @location(5) m3: vec4f,
  @location(6) color: vec4f,
) -> Out {
  let model = mat4x4f(m0, m1, m2, m3);
  let world = model * vec4f(p, 1.0);
  var o: Out;
  o.pos = cam.viewProj * world;
  o.clip = o.pos;
  o.prevClip = cam.prevViewProj * world;
  o.world = world.xyz;
  o.object = p;
  // inverse transpose of the 3x3 part, up to 1 / det (only the direction matters)
  let c0 = m0.xyz;
  let c1 = m1.xyz;
  let c2 = m2.xyz;
  let det = dot(c0, cross(c1, c2));
  o.n = mat3x3f(cross(c1, c2), cross(c2, c0), cross(c0, c1)) * n * select(1.0, -1.0, det < 0.0);
  o.color = color.rgb;
  return o;
}
`;

/** The built-in material (what the default `surface()` text compiles to; e2e compares them). */
export const MESH_FRAGMENT_WGSL = /* wgsl */ `
${GBUFFER_WGSL}
@fragment fn ${FRAGMENT_ENTRY}(
  @location(0) world: vec3f, @location(1) n: vec3f, @location(2) color: vec3f,
  @location(3) object: vec3f, @location(4) clip: vec4f, @location(5) prevClip: vec4f,
  @builtin(front_facing) front: bool,
) -> GBufferOut {
  let nn = normalize(select(-n, n, front));
  return gbufferLit(color, nn, ${SURFACE_DEFAULT_ROUGHNESS.toFixed(1)}, ${SURFACE_DEFAULT_METALLIC.toFixed(1)},
    vec3f(0.0), gbufferVelocity(clip, prevClip));
}
`;

const VERTEX = 1;
const FRAGMENT = 2;

interface MeshShared {
  camLayout: GPUBindGroupLayout;
  frameLayout: GPUBindGroupLayout;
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
  s = {
    camLayout,
    frameLayout,
    layout: device.createPipelineLayout({
      label: 'scene meshes',
      bindGroupLayouts: [camLayout, frameLayout],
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

export interface MeshPassOptions {
  /** The scene to draw (the output's scene mirror); null = nothing. Read once per frame. */
  scene: () => MeshSceneSource | null;
  /** The applied `surface()` pipeline on `device` (null = the built-in material). */
  surface?: (device: GPUDevice) => GPURenderPipeline | null;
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
}

export type MeshPass = Pass & {
  readonly name: typeof MESH_PASS;
  readonly slot: 'opaque';
  readonly instances: MeshInstances;
  device: GPUDevice | null;
  pipeline: GPURenderPipeline | null;
  verts: GPUBuffer | null;
  inst: GPUBuffer | null;
  frameBuf: GPUBuffer | null;
  frameBind: GPUBindGroup | null;
  readonly frameData: Float32Array<ArrayBuffer>;
  /** Instances the GPU buffer holds. */
  capacity: number;
  /** `instances.version` last uploaded (-1: nothing). */
  uploaded: number;
  uploads: number;
  bind: GPUBindGroup | null;
  bindCamera: GPUBuffer | null;
  userSurface: boolean;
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
    frameBuf: null,
    frameBind: null,
    frameData: new Float32Array(FRAME_FLOAT_COUNT),
    capacity: 0,
    uploaded: -1,
    uploads: 0,
    bind: null,
    bindCamera: null,
    userSurface: false,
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
  syncMeshInstances(self.instances, self.o.scene());
  uploadMeshPass(self, device);
}

/** Write the instances when they changed (grow the buffer by doubling when they do not fit). */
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
    self.capacity = cap;
  }
  if (m.count > 0) {
    device.queue.writeBuffer(self.inst, 0, m.data, 0, m.count * (MESH_INSTANCE_BYTES / 4));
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
  const user = self.o.bypassUser?.() ? null : (self.o.surface?.(ctx.device) ?? null);
  self.userSurface = user !== null;
  const rp = beginGBufferPass(encoder, targets, 'scene meshes');
  rp.setPipeline(user ?? self.pipeline);
  rp.setBindGroup(0, self.bind);
  rp.setBindGroup(1, self.frameBind);
  rp.setVertexBuffer(0, self.verts);
  rp.setVertexBuffer(1, self.inst);
  drawMeshShapes(rp, self.instances.ranges, self.capacity);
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
  rp.setVertexBuffer(0, self.verts);
  rp.setVertexBuffer(1, self.inst);
  drawMeshShapes(rp, self.instances.ranges, self.capacity);
  rp.end();
  self.shadowDraws++;
}

export function destroyMeshPass(self: MeshPass): void {
  self.verts?.destroy();
  self.inst?.destroy();
  self.frameBuf?.destroy();
  self.verts = null;
  self.inst = null;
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
