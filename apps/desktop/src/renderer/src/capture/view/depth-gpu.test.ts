import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });

import { createDepthGpu, drawDepthGpu } from './depth-gpu';

function mk() {
  const textures: unknown[] = [];
  const device = {
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: () => ({ destroy() {} }),
    createTexture: (d: unknown) => {
      textures.push(d);
      return { width: 0, height: 0, destroy() {}, createView: () => ({}) };
    },
    createBindGroup: () => ({}),
    queue: { writeTexture() {}, writeBuffer() {}, submit() {} },
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
      finish: () => ({}),
    }),
  } as unknown as GPUDevice;
  const canvas = {
    width: 4,
    height: 4,
    getContext: () => ({
      configure() {},
      unconfigure() {},
      getCurrentTexture: () => ({ createView: () => ({}) }),
    }),
  } as unknown as HTMLCanvasElement;
  return { gpu: createDepthGpu(device, canvas), textures };
}

describe('DepthGpu.draw bounds', () => {
  it('allocates for sane dims and skips zero / huge / short-data dims', () => {
    const { gpu, textures } = mk();
    drawDepthGpu(gpu, new Float32Array(4), 2, 2, 0, 5);
    expect(textures.length).toBe(1);
    drawDepthGpu(gpu, new Float32Array(4), 0, 4294967296, 0, 5);
    drawDepthGpu(gpu, new Float32Array(4), 65535, 65535, 0, 5);
    drawDepthGpu(gpu, new Float32Array(4), 4, 4, 0, 5); // claims 16 floats, has 4
    expect(textures.length).toBe(1);
    expect(gpu.submits).toBe(1);
  });
});
