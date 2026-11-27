/**
 * GPU side of the free-particles lane (stage 1's 1,000,000 particles): the particle storage
 * buffer (seeded deterministically), the Params uniform, the fixed explicit bind group layouts
 * every (re)compiled compute / render pipeline is created against, and the encode helpers.
 * No canvas, no frame loop, no revision bookkeeping: a host owns those (the stage-1 `Engine`
 * today: device, canvas, loop, apply path; the stage-3 `FreeParticlesPass` only draws).
 *
 * The compute pipeline comes from the user's GLSL `acceleration(position, velocity, time)` through
 * the host template (fragment id `acceleration`, particle template kind, 32 B particles); see
 * docs/architecture.md "Free-particles lane".
 */
import { FREE_LAYOUT, FREE_PARAMS_FLOATS, freeWorkgroupCount, writeFreeParams } from './layout';
import type { FreeParamsInput } from './layout';
import { FREE_WORLD_UNIFORM_BYTES, writeFreeWorld, type FreeWorldLook } from './world';
import { freeRenderWgsl } from './render';
import { seedFreeParticles } from './seed';

// WebGPU flag values (spec constants), local so the module also loads in Node tests.
const BUFFER_UNIFORM = 0x40;
const BUFFER_STORAGE = 0x80;
const BUFFER_COPY_DST = 0x08;
const BUFFER_COPY_SRC = 0x04;
const BUFFER_MAP_READ = 0x01;
const MAP_MODE_READ = 0x1;
const STAGE_VERTEX = 0x1;
const STAGE_FRAGMENT = 0x2;
const STAGE_COMPUTE = 0x4;

const ADD: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one', operation: 'add' };

export interface FreeParticlesGpuOptions {
  count: number;
  seed?: number;
  /** Colour format the orbit view draws into (stage 1: the host graph scene, rgba16float). */
  format: GPUTextureFormat;
}

/** Bytes of the particle storage buffer for `count` particles. */
export const freeParticleBytes = (count: number): number => count * FREE_LAYOUT.particle.size;

export class FreeParticlesGpu {
  readonly count: number;
  readonly particles: GPUBuffer;
  readonly params: GPUBuffer;
  readonly computeLayout: GPUPipelineLayout;
  readonly renderLayout: GPUPipelineLayout;
  readonly computeBindGroup: GPUBindGroup;
  readonly renderBindGroup: GPUBindGroup;
  private readonly paramsData = new Float32Array(FREE_PARAMS_FLOATS);
  private readonly worldData = new Float32Array(FREE_WORLD_UNIFORM_BYTES / 4);
  private worldBuffer: GPUBuffer | null = null;
  private readonly worldDraws = new Map<string, GPURenderPipeline>();
  private worldLayout: GPUBindGroupLayout | null = null;
  private worldBind: { camera: GPUBuffer; group: GPUBindGroup } | null = null;

  constructor(
    readonly device: GPUDevice,
    private readonly o: FreeParticlesGpuOptions,
  ) {
    this.count = o.count;
    this.particles = device.createBuffer({
      label: 'particles',
      size: freeParticleBytes(o.count),
      // COPY_SRC: readParticles() (test / verification readback).
      usage: BUFFER_STORAGE | BUFFER_COPY_DST | BUFFER_COPY_SRC,
    });
    device.queue.writeBuffer(this.particles, 0, seedFreeParticles(o.count, o.seed ?? 1));
    this.params = device.createBuffer({
      label: 'params',
      size: FREE_LAYOUT.params.size,
      usage: BUFFER_UNIFORM | BUFFER_COPY_DST,
    });

    // Fixed explicit layouts: every compute (and render) pipeline is created against these,
    // so recompiles reuse the same bind groups and buffers.
    const pb = FREE_LAYOUT.particlesBinding;
    const ub = FREE_LAYOUT.paramsBinding;
    const computeBgl = device.createBindGroupLayout({
      label: 'compute bgl',
      entries: [
        { binding: pb, visibility: STAGE_COMPUTE, buffer: { type: 'storage' } },
        { binding: ub, visibility: STAGE_COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const renderBgl = device.createBindGroupLayout({
      label: 'render bgl',
      entries: [
        { binding: pb, visibility: STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: ub, visibility: STAGE_VERTEX | STAGE_FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const entries = [
      { binding: pb, resource: { buffer: this.particles } },
      { binding: ub, resource: { buffer: this.params } },
    ];
    this.computeLayout = device.createPipelineLayout({
      label: 'compute',
      bindGroupLayouts: [computeBgl],
    });
    this.renderLayout = device.createPipelineLayout({
      label: 'render',
      bindGroupLayouts: [renderBgl],
    });
    this.computeBindGroup = device.createBindGroup({
      label: 'compute',
      layout: computeBgl,
      entries,
    });
    this.renderBindGroup = device.createBindGroup({ label: 'render', layout: renderBgl, entries });
  }

  computeDescriptor(module: GPUShaderModule): GPUComputePipelineDescriptor {
    return {
      label: 'particles compute',
      layout: this.computeLayout,
      compute: { module, entryPoint: 'main' },
    };
  }

  /** The stage-1 (orbit view) render pipeline for a shader module with entry points vs / fs. */
  renderDescriptor(module: GPUShaderModule): GPURenderPipelineDescriptor {
    return {
      label: 'particles render',
      layout: this.renderLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: this.o.format, blend: { color: ADD, alpha: ADD } }],
      },
      primitive: { topology: 'point-list' },
    };
  }

  /** Upload the Params uniform (time, dt, resolution, audio[8], midi[16]). */
  writeParams(p: FreeParamsInput): void {
    writeFreeParams(this.paramsData, p);
    this.device.queue.writeBuffer(this.params, 0, this.paramsData);
  }

  /** One compute pass over every particle with `pipeline` (built against `computeLayout`). */
  encodeCompute(encoder: GPUCommandEncoder, pipeline: GPUComputePipeline): void {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(FREE_LAYOUT.bindGroup, this.computeBindGroup);
    pass.dispatchWorkgroups(freeWorkgroupCount(this.count));
    pass.end();
  }

  /** Stage-1 view: draw every particle into an open render pass. */
  drawOrbit(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline): void {
    pass.setPipeline(pipeline);
    pass.setBindGroup(FREE_LAYOUT.bindGroup, this.renderBindGroup);
    pass.draw(this.count);
  }

  /**
   * Stage-3 view: draw the first `count` particles in world space through the Camera block,
   * depth-tested (less, no write) against the colour / depth targets' formats. Pipelines are
   * created on first use per format pair.
   */
  drawWorld(
    pass: GPURenderPassEncoder,
    o: {
      cameraBuffer: GPUBuffer;
      colorFormat: GPUTextureFormat;
      depthFormat: GPUTextureFormat;
      count: number;
      /** Stage-3 world transform + look (offset / scale / point size / opacity). */
      look: FreeWorldLook;
    },
  ): void {
    const key = `${o.colorFormat}/${o.depthFormat}`;
    let pipeline = this.worldDraws.get(key);
    if (!pipeline) {
      const d = this.device;
      this.worldLayout ??= d.createBindGroupLayout({
        label: 'free world bgl',
        entries: [
          { binding: 0, visibility: STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
          { binding: 1, visibility: STAGE_VERTEX | STAGE_FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 2, visibility: STAGE_VERTEX, buffer: { type: 'uniform' } },
          { binding: 3, visibility: STAGE_VERTEX, buffer: { type: 'uniform' } },
        ],
      });
      const module = d.createShaderModule({
        label: 'free world render',
        code: freeRenderWgsl('camera'),
      });
      pipeline = d.createRenderPipeline({
        label: 'free particles world',
        layout: d.createPipelineLayout({ bindGroupLayouts: [this.worldLayout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [{ format: o.colorFormat, blend: { color: ADD, alpha: ADD } }],
        },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: o.depthFormat, depthWriteEnabled: false, depthCompare: 'less' },
      });
      this.worldDraws.set(key, pipeline);
    }
    this.worldBuffer ??= this.device.createBuffer({
      label: 'free world look',
      size: FREE_WORLD_UNIFORM_BYTES,
      usage: BUFFER_UNIFORM | BUFFER_COPY_DST,
    });
    writeFreeWorld(this.worldData, o.look);
    this.device.queue.writeBuffer(this.worldBuffer, 0, this.worldData);
    if (this.worldBind?.camera !== o.cameraBuffer) {
      this.worldBind = {
        camera: o.cameraBuffer,
        group: this.device.createBindGroup({
          label: 'free world',
          layout: this.worldLayout!,
          entries: [
            { binding: 0, resource: { buffer: this.particles } },
            { binding: 1, resource: { buffer: this.params } },
            { binding: 2, resource: { buffer: o.cameraBuffer } },
            { binding: 3, resource: { buffer: this.worldBuffer } },
          ],
        }),
      };
    }
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.worldBind.group);
    pass.draw(6 * Math.max(0, Math.min(o.count, this.count)));
  }

  /**
   * Read back the first `count` particles (raw floats, FREE_LAYOUT.particle order). Verification /
   * test use: proves particle state survives an apply.
   */
  async readParticles(count: number): Promise<Float32Array> {
    const n = Math.max(1, Math.min(count, this.count));
    const size = n * FREE_LAYOUT.particle.size;
    const staging = this.device.createBuffer({
      label: 'particles readback',
      size,
      usage: BUFFER_MAP_READ | BUFFER_COPY_DST,
    });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.particles, 0, staging, 0, size);
    this.device.queue.submit([encoder.finish()]);
    await staging.mapAsync(MAP_MODE_READ);
    const out = new Float32Array(staging.getMappedRange().slice(0));
    staging.unmap();
    staging.destroy();
    return out;
  }

  /** Release the buffers (the device is the host's to destroy). */
  dispose(): void {
    this.particles.destroy();
    this.params.destroy();
    this.worldBuffer?.destroy();
  }
}
