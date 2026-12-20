/**
 * M2 occlusion cube pass (slot `opaque`): one world-fixed, simply lit cube, depth less + write.
 * The model matrix is set by the host (`place`); the pass knows nothing about phone poses.
 */
import { srgbRgbaToLinear } from '@render-riff/gpu-pass';
import type { Mat4 } from '../camera/mat4';
import { beginLoadPass, type FrameContext, type FrameTargets, type Pass } from '../pipeline/pass';
import { cubeVertices, CUBE_UNIFORM_BYTES, CUBE_VERTEX_COUNT, CUBE_VERTEX_FLOATS } from './cube';
import { CUBE_WGSL } from './shaders';
export type CubePass = Pass & {
  readonly name: 'm2-cube';
  readonly slot: 'opaque';
  /** Model matrix (unit cube -> world); null = nothing drawn. */
  model: Mat4 | null;
  color: readonly [number, number, number, number];
  device: GPUDevice | null;
  pipeline: GPURenderPipeline | null;
  formats: string;
  uniform: GPUBuffer | null;
  verts: GPUBuffer | null;
  bind: GPUBindGroup | null;
  readonly data: Float32Array<ArrayBuffer>;
  prepare(ctx: FrameContext): void;
  encode(encoder: GPUCommandEncoder, targets: FrameTargets): void;
  destroy(): void;
};

export function createCubePass(): CubePass {
  const self: CubePass = {
    name: 'm2-cube',
    slot: 'opaque' as const,
    model: null,
    color: [1, 0.55, 0.15, 1],
    device: null,
    pipeline: null,
    formats: '',
    uniform: null,
    verts: null,
    bind: null,
    data: new Float32Array(CUBE_UNIFORM_BYTES / 4),
    prepare: (ctx) => prepareCubePass(self, ctx),
    encode: (encoder, targets) => encodeCubePass(self, encoder, targets),
    destroy: () => destroyCubePass(self),
  };
  return self;
}

export function prepareCubePass(self: CubePass, ctx: FrameContext): void {
  const { device } = ctx;
  if (self.device !== device) {
    destroyCubePass(self);
    self.device = device;
    self.uniform = device.createBuffer({
      size: CUBE_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const v = cubeVertices();
    self.verts = device.createBuffer({
      size: v.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(self.verts, 0, v);
  }
  const formats = `${ctx.colorFormat}/${ctx.depthFormat}`;
  if (!self.pipeline || self.formats !== formats) {
    const module = device.createShaderModule({ code: CUBE_WGSL });
    self.pipeline = device.createRenderPipeline({
      label: 'stage3 cube',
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
        ],
      },
      fragment: { module, entryPoint: 'fs', targets: [{ format: ctx.colorFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
      depthStencil: { format: ctx.depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
    });
    self.formats = formats;
    self.bind = null;
  }
  // the Camera buffer is the host's and stable; rebuild only with the pipeline
  self.bind ??= device.createBindGroup({
    layout: self.pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: ctx.cameraBuffer } },
      { binding: 1, resource: { buffer: self.uniform! } },
    ],
  });
  if (self.model) {
    self.data.set(self.model, 0);
    self.data.set(srgbRgbaToLinear(self.color), 16); // sRGB-authored -> linear scene
    device.queue.writeBuffer(self.uniform!, 0, self.data);
  }
}

export function encodeCubePass(
  self: CubePass,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
): void {
  if (!self.model || !self.pipeline || !self.bind) return;
  const rp = beginLoadPass(encoder, targets, 'stage3 cube');
  rp.setPipeline(self.pipeline);
  rp.setBindGroup(0, self.bind);
  rp.setVertexBuffer(0, self.verts!);
  rp.draw(CUBE_VERTEX_COUNT);
  rp.end();
}

export function destroyCubePass(self: CubePass): void {
  self.uniform?.destroy();
  self.verts?.destroy();
  self.uniform = null;
  self.verts = null;
  self.pipeline = null;
  self.bind = null;
  self.device = null;
}
