/**
 * M2 occlusion cube pass (slot `opaque`): one world-fixed, simply lit cube, depth less + write.
 * The model matrix is set by the host (`place`); the pass knows nothing about phone poses.
 */
import { srgbRgbaToLinear } from '@render-riff/gpu-pass';
import type { Mat4 } from '../camera/mat4';
import { beginLoadPass, type FrameContext, type FrameTargets, type Pass } from '../pipeline/pass';
import { cubeVertices, CUBE_UNIFORM_BYTES, CUBE_VERTEX_COUNT, CUBE_VERTEX_FLOATS } from './cube';
import { CUBE_WGSL } from './shaders';

export class CubePass implements Pass {
  readonly name = 'm2-cube';
  readonly slot = 'opaque' as const;
  /** Model matrix (unit cube -> world); null = nothing drawn. */
  model: Mat4 | null = null;
  color: readonly [number, number, number, number] = [1, 0.55, 0.15, 1];
  private device: GPUDevice | null = null;
  private pipeline: GPURenderPipeline | null = null;
  private formats = '';
  private uniform: GPUBuffer | null = null;
  private verts: GPUBuffer | null = null;
  private bind: GPUBindGroup | null = null;
  private readonly data = new Float32Array(CUBE_UNIFORM_BYTES / 4);

  prepare(ctx: FrameContext): void {
    const { device } = ctx;
    if (this.device !== device) {
      this.destroy();
      this.device = device;
      this.uniform = device.createBuffer({
        size: CUBE_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const v = cubeVertices();
      this.verts = device.createBuffer({
        size: v.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(this.verts, 0, v);
    }
    const formats = `${ctx.colorFormat}/${ctx.depthFormat}`;
    if (!this.pipeline || this.formats !== formats) {
      const module = device.createShaderModule({ code: CUBE_WGSL });
      this.pipeline = device.createRenderPipeline({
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
      this.formats = formats;
      this.bind = null;
    }
    // the Camera buffer is the host's and stable; rebuild only with the pipeline
    this.bind ??= device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: ctx.cameraBuffer } },
        { binding: 1, resource: { buffer: this.uniform! } },
      ],
    });
    if (this.model) {
      this.data.set(this.model, 0);
      this.data.set(srgbRgbaToLinear(this.color), 16); // sRGB-authored -> linear scene
      device.queue.writeBuffer(this.uniform!, 0, this.data);
    }
  }

  encode(encoder: GPUCommandEncoder, targets: FrameTargets): void {
    if (!this.model || !this.pipeline || !this.bind) return;
    const rp = beginLoadPass(encoder, targets, 'stage3 cube');
    rp.setPipeline(this.pipeline);
    rp.setBindGroup(0, this.bind);
    rp.setVertexBuffer(0, this.verts!);
    rp.draw(CUBE_VERTEX_COUNT);
    rp.end();
  }

  destroy(): void {
    this.uniform?.destroy();
    this.verts?.destroy();
    this.uniform = null;
    this.verts = null;
    this.pipeline = null;
    this.bind = null;
    this.device = null;
  }
}
