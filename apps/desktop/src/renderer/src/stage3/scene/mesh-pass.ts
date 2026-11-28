/**
 * Scene mesh pass (SC02, decision 0014 Q21): draws every `mesh` entity (primitive `cube`) of the
 * scene the output window renders (the scene mirror, SC01) in ONE instanced draw, slot `opaque`,
 * into the stage-3 views' linear HDR `scene` target with depth test `less` + depth write, so it
 * composes with the capture background, the particles, the grid and the post chain like the M2
 * cube does. Game view and scene view (`passes.add(pass, { scene: true })`): `prepare` (game view
 * only, once per frame) syncs the instances; both views encode with their camera.
 *
 * Instances (mesh-instances.ts): world matrix + linear colour, repacked only when the mirror's
 * revision changes and uploaded only then; the GPU buffer is reused and grows by doubling.
 *
 * Shading is a placeholder: Lambert against a fixed world direction + a small ambient (normals by
 * the inverse transpose of the model matrix, so non-uniform scale shades correctly). 4b T414
 * replaces it with G-buffer lighting: everything shading-specific is `MESH_WGSL` (or the `wgsl`
 * option, same entry points / bindings / vertex layout), so the pass can be swapped whole.
 * Plain data + functions.
 */
import { CAMERA_WGSL } from '../camera/uniforms';
import { cubeVertices, CUBE_VERTEX_COUNT, CUBE_VERTEX_FLOATS } from '../background/cube';
import { beginLoadPass, type FrameContext, type FrameTargets, type Pass } from '../pipeline/pass';
import {
  createMeshInstances,
  MESH_INSTANCE_BYTES,
  syncMeshInstances,
  type MeshInstances,
  type MeshSceneSource,
} from './mesh-instances';

export const MESH_PASS = 'scene-meshes';

/**
 * Vertex inputs: @location(0) position, (1) normal (per vertex, unit cube -0.5..0.5);
 * (2..5) model matrix columns, (6) linear colour (per instance). Bind group 0: the Camera block.
 */
export const MESH_WGSL = /* wgsl */ `
${CAMERA_WGSL}
@group(0) @binding(0) var<uniform> cam: Camera;

struct Out { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) color: vec3f };

@vertex fn vs(
  @location(0) p: vec3f, @location(1) n: vec3f,
  @location(2) m0: vec4f, @location(3) m1: vec4f, @location(4) m2: vec4f, @location(5) m3: vec4f,
  @location(6) color: vec4f,
) -> Out {
  let model = mat4x4f(m0, m1, m2, m3);
  var o: Out;
  o.pos = cam.viewProj * (model * vec4f(p, 1.0));
  // inverse transpose of the 3x3 part, up to 1 / det (only the direction matters)
  let c0 = m0.xyz;
  let c1 = m1.xyz;
  let c2 = m2.xyz;
  let det = dot(c0, cross(c1, c2));
  o.n = mat3x3f(cross(c1, c2), cross(c2, c0), cross(c0, c1)) * n * select(1.0, -1.0, det < 0.0);
  o.color = color.rgb;
  return o;
}

@fragment fn fs(i: Out, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let l = normalize(vec3f(0.4, 0.8, 0.3));
  let n = normalize(select(-i.n, i.n, front));
  let k = 0.2 + 0.8 * max(dot(n, l), 0.0);
  return vec4f(i.color * k, 1.0);
}
`;

export interface MeshPassOptions {
  /** The scene to draw (the output's scene mirror); null = nothing. Read once per frame. */
  scene: () => MeshSceneSource | null;
  /** Replacement shading (same interface as `MESH_WGSL`). */
  wgsl?: string;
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
}

export type MeshPass = Pass & {
  readonly name: typeof MESH_PASS;
  readonly slot: 'opaque';
  readonly instances: MeshInstances;
  device: GPUDevice | null;
  pipeline: GPURenderPipeline | null;
  formats: string;
  verts: GPUBuffer | null;
  inst: GPUBuffer | null;
  /** Instances the GPU buffer holds. */
  capacity: number;
  /** `instances.version` last uploaded (-1: nothing). */
  uploaded: number;
  uploads: number;
  bind: GPUBindGroup | null;
  bindCamera: GPUBuffer | null;
  readonly o: MeshPassOptions;
  prepare(ctx: FrameContext): void;
  encode(encoder: GPUCommandEncoder, targets: FrameTargets): void;
  destroy(): void;
};

export function createMeshPass(o: MeshPassOptions): MeshPass {
  const self: MeshPass = {
    name: MESH_PASS,
    slot: 'opaque',
    instances: createMeshInstances(),
    device: null,
    pipeline: null,
    formats: '',
    verts: null,
    inst: null,
    capacity: 0,
    uploaded: -1,
    uploads: 0,
    bind: null,
    bindCamera: null,
    o,
    prepare: (ctx) => prepareMeshPass(self, ctx),
    encode: (encoder, targets) => encodeMeshPass(self, encoder, targets),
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
  };
}

export function prepareMeshPass(self: MeshPass, ctx: FrameContext): void {
  const { device } = ctx;
  if (self.device !== device) {
    destroyMeshPass(self);
    self.device = device;
    const v = cubeVertices();
    self.verts = device.createBuffer({
      label: 'scene meshes: cube',
      size: v.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(self.verts, 0, v);
  }
  const formats = `${ctx.colorFormat}/${ctx.depthFormat}`;
  if (!self.pipeline || self.formats !== formats) {
    const module = device.createShaderModule({
      label: 'scene meshes',
      code: self.o.wgsl ?? MESH_WGSL,
    });
    self.pipeline = device.createRenderPipeline({
      label: 'scene meshes',
      layout: 'auto',
      vertex: {
        module,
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
      fragment: { module, entryPoint: 'fs', targets: [{ format: ctx.colorFormat }] },
      // no culling: a mirrored (negative-scale) instance flips the winding
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: ctx.depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
    });
    self.formats = formats;
    self.bind = null;
  }
  if (!self.bind || self.bindCamera !== ctx.cameraBuffer) {
    self.bind = device.createBindGroup({
      layout: self.pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: ctx.cameraBuffer } }],
    });
    self.bindCamera = ctx.cameraBuffer;
  }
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
): void {
  const n = Math.min(self.instances.count, self.capacity);
  if (n === 0 || !self.pipeline || !self.bind || !self.inst || !self.verts) return;
  const rp = beginLoadPass(encoder, targets, 'scene meshes');
  rp.setPipeline(self.pipeline);
  rp.setBindGroup(0, self.bind);
  rp.setVertexBuffer(0, self.verts);
  rp.setVertexBuffer(1, self.inst);
  rp.draw(CUBE_VERTEX_COUNT, n);
  rp.end();
}

export function destroyMeshPass(self: MeshPass): void {
  self.verts?.destroy();
  self.inst?.destroy();
  self.verts = null;
  self.inst = null;
  self.capacity = 0;
  self.uploaded = -1;
  self.pipeline = null;
  self.bind = null;
  self.bindCamera = null;
  self.device = null;
}
