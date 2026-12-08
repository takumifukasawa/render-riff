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
 *
 * R416: the template re-seeds a particle that left the bound or went non-finite (with the same
 * per-index rule as `seedFreeParticles`) and sets the `reseeds` flag; the host reads the flag back
 * (`encodeReseedRead...` / `afterSubmitReseed...`) to tell the user. `reset` re-seeds every particle.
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
  /** Colour format the orbit view draws into (stage 1: the host graph scene, rgba16float). */
  format: GPUTextureFormat;
}

/** Bytes of the particle storage buffer for `count` particles. */
export const freeParticleBytes = (count: number): number => count * FREE_LAYOUT.particle.size;
export type FreeParticlesGpu = {
  readonly count: number;
  readonly particles: GPUBuffer;
  /** R416: u32 flag the template sets when it re-seeded a particle (cleared by the host). */
  readonly reseeds: GPUBuffer;
  readonly reseedsRead: GPUBuffer;
  /** R416: a flag copy is encoded (`pending`) or being mapped (`mapping`). */
  reseedRead: 'idle' | 'pending' | 'mapping';
  /** R416: readbacks that found at least one re-seeded particle. */
  reseedHits: number;
  /**
   * C403 / CS06: the spawn, uploaded once at creation into this GPU buffer and copied into
   * `particles` on the GPU by `resetFreeParticlesGpu`. Seeding 1M particles costs ~27 ms of main
   * thread in the output; re-uploading a kept CPU copy (32 MB) still cost 3-7 ms, up to 27 ms on a
   * loaded machine (a dropped frame inside Restart, CS06); a GPU copy costs no main thread.
   */
  readonly spawn: GPUBuffer;
  params: GPUBuffer;
  computeLayout: GPUPipelineLayout;
  renderLayout: GPUPipelineLayout;
  computeBindGroup: GPUBindGroup;
  renderBindGroup: GPUBindGroup;
  readonly paramsData: Float32Array<ArrayBuffer>;
  readonly worldData: Float32Array<ArrayBuffer>;
  worldBuffer: GPUBuffer | null;
  readonly worldDraws: Map<string, GPURenderPipeline>;
  worldLayout: GPUBindGroupLayout | null;
  worldBind: { camera: GPUBuffer; group: GPUBindGroup } | null;
  readonly device: GPUDevice;
  readonly o: FreeParticlesGpuOptions;
};

export function createFreeParticlesGpu(
  device: GPUDevice,
  o: FreeParticlesGpuOptions,
): FreeParticlesGpu {
  const self = {
    count: o.count,
    particles: device.createBuffer({
      label: 'particles',
      size: freeParticleBytes(o.count),
      // COPY_SRC: readParticles() (test / verification readback).
      usage: BUFFER_STORAGE | BUFFER_COPY_DST | BUFFER_COPY_SRC,
    }),
    reseeds: device.createBuffer({
      label: 'particle reseeds',
      size: 4,
      usage: BUFFER_STORAGE | BUFFER_COPY_DST | BUFFER_COPY_SRC,
    }),
    reseedsRead: device.createBuffer({
      label: 'particle reseeds read',
      size: 4,
      usage: BUFFER_MAP_READ | BUFFER_COPY_DST,
    }),
    reseedRead: 'idle',
    reseedHits: 0,
    paramsData: new Float32Array(FREE_PARAMS_FLOATS),
    worldData: new Float32Array(FREE_WORLD_UNIFORM_BYTES / 4),
    worldBuffer: null,
    worldDraws: new Map<string, GPURenderPipeline>(),
    worldLayout: null,
    worldBind: null,
    device,
    o,
  } as FreeParticlesGpu;
  const spawn = device.createBuffer({
    label: 'particle spawn',
    size: freeParticleBytes(o.count),
    usage: BUFFER_COPY_SRC | BUFFER_COPY_DST,
  });
  (self as { spawn: GPUBuffer }).spawn = spawn;
  device.queue.writeBuffer(spawn, 0, seedFreeParticles(o.count));
  copySpawn(self);
  self.params = device.createBuffer({
    label: 'params',
    size: FREE_LAYOUT.params.size,
    usage: BUFFER_UNIFORM | BUFFER_COPY_DST,
  });
  const pb = FREE_LAYOUT.particlesBinding;
  const ub = FREE_LAYOUT.paramsBinding;
  const rb = FREE_LAYOUT.reseedsBinding;
  const computeBgl = device.createBindGroupLayout({
    label: 'compute bgl',
    entries: [
      { binding: pb, visibility: STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: ub, visibility: STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: rb, visibility: STAGE_COMPUTE, buffer: { type: 'storage' } },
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
    { binding: pb, resource: { buffer: self.particles } },
    { binding: ub, resource: { buffer: self.params } },
  ];
  self.computeLayout = device.createPipelineLayout({
    label: 'compute',
    bindGroupLayouts: [computeBgl],
  });
  self.renderLayout = device.createPipelineLayout({
    label: 'render',
    bindGroupLayouts: [renderBgl],
  });
  self.computeBindGroup = device.createBindGroup({
    label: 'compute',
    layout: computeBgl,
    entries: [...entries, { binding: rb, resource: { buffer: self.reseeds } }],
  });
  self.renderBindGroup = device.createBindGroup({ label: 'render', layout: renderBgl, entries });
  return self;
}

export function computeDescriptorFreeParticlesGpu(
  self: FreeParticlesGpu,
  module: GPUShaderModule,
): GPUComputePipelineDescriptor {
  return {
    label: 'particles compute',
    layout: self.computeLayout,
    compute: { module, entryPoint: 'main' },
  };
}

/** The stage-1 (orbit view) render pipeline for a shader module with entry points vs / fs. */
export function renderDescriptorFreeParticlesGpu(
  self: FreeParticlesGpu,
  module: GPUShaderModule,
): GPURenderPipelineDescriptor {
  return {
    label: 'particles render',
    layout: self.renderLayout,
    vertex: { module, entryPoint: 'vs' },
    fragment: {
      module,
      entryPoint: 'fs',
      targets: [{ format: self.o.format, blend: { color: ADD, alpha: ADD } }],
    },
    primitive: { topology: 'point-list' },
  };
}

/** Upload the Params uniform (time, dt, resolution, audio[8], midi[16]). */
export function writeParamsFreeParticlesGpu(self: FreeParticlesGpu, p: FreeParamsInput): void {
  writeFreeParams(self.paramsData, p);
  self.device.queue.writeBuffer(self.params, 0, self.paramsData);
}

/** One compute pass over every particle with `pipeline` (built against `computeLayout`). */
export function encodeComputeFreeParticlesGpu(
  self: FreeParticlesGpu,
  encoder: GPUCommandEncoder,
  pipeline: GPUComputePipeline,
): void {
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(FREE_LAYOUT.bindGroup, self.computeBindGroup);
  pass.dispatchWorkgroups(freeWorkgroupCount(self.count));
  pass.end();
}

/** Stage-1 view: draw every particle into an open render pass. */
export function drawOrbitFreeParticlesGpu(
  self: FreeParticlesGpu,
  pass: GPURenderPassEncoder,
  pipeline: GPURenderPipeline,
): void {
  pass.setPipeline(pipeline);
  pass.setBindGroup(FREE_LAYOUT.bindGroup, self.renderBindGroup);
  pass.draw(self.count);
}

/**
 * Stage-3 view: draw the first `count` particles in world space through the Camera block,
 * depth-tested (less, no write) against the colour / depth targets' formats. Pipelines are
 * created on first use per format pair.
 */
export function drawWorldFreeParticlesGpu(
  self: FreeParticlesGpu,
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
  let pipeline = self.worldDraws.get(key);
  if (!pipeline) {
    const d = self.device;
    self.worldLayout ??= d.createBindGroupLayout({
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
      layout: d.createPipelineLayout({ bindGroupLayouts: [self.worldLayout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: o.colorFormat, blend: { color: ADD, alpha: ADD } }],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: o.depthFormat, depthWriteEnabled: false, depthCompare: 'less' },
    });
    self.worldDraws.set(key, pipeline);
  }
  self.worldBuffer ??= self.device.createBuffer({
    label: 'free world look',
    size: FREE_WORLD_UNIFORM_BYTES,
    usage: BUFFER_UNIFORM | BUFFER_COPY_DST,
  });
  writeFreeWorld(self.worldData, o.look);
  self.device.queue.writeBuffer(self.worldBuffer, 0, self.worldData);
  if (self.worldBind?.camera !== o.cameraBuffer) {
    self.worldBind = {
      camera: o.cameraBuffer,
      group: self.device.createBindGroup({
        label: 'free world',
        layout: self.worldLayout!,
        entries: [
          { binding: 0, resource: { buffer: self.particles } },
          { binding: 1, resource: { buffer: self.params } },
          { binding: 2, resource: { buffer: o.cameraBuffer } },
          { binding: 3, resource: { buffer: self.worldBuffer } },
        ],
      }),
    };
  }
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, self.worldBind.group);
  pass.draw(6 * Math.max(0, Math.min(o.count, self.count)));
}

/**
 * Read back the first `count` particles (raw floats, FREE_LAYOUT.particle order). Verification /
 * test use: proves particle state survives an apply.
 */
export async function readParticlesFreeParticlesGpu(
  self: FreeParticlesGpu,
  count: number,
): Promise<Float32Array> {
  const n = Math.max(1, Math.min(count, self.count));
  const size = n * FREE_LAYOUT.particle.size;
  const staging = self.device.createBuffer({
    label: 'particles readback',
    size,
    usage: BUFFER_MAP_READ | BUFFER_COPY_DST,
  });
  const encoder = self.device.createCommandEncoder();
  encoder.copyBufferToBuffer(self.particles, 0, staging, 0, size);
  self.device.queue.submit([encoder.finish()]);
  await staging.mapAsync(MAP_MODE_READ);
  const out = new Float32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();
  return out;
}

/** R416 `particles.reset`: every particle back to its spawn (a GPU copy, C403 / CS06). */
export function resetFreeParticlesGpu(self: FreeParticlesGpu): void {
  copySpawn(self);
}

function copySpawn(self: FreeParticlesGpu): void {
  const encoder = self.device.createCommandEncoder({ label: 'particle spawn copy' });
  encoder.copyBufferToBuffer(self.spawn, 0, self.particles, 0, freeParticleBytes(self.count));
  self.device.queue.submit([encoder.finish()]);
}

/**
 * R416: after the frame's compute, copy the re-seed flag out and clear it (one copy in flight;
 * false = a previous copy is still being read). Call `afterSubmitReseed...` after the submit.
 */
export function encodeReseedReadFreeParticlesGpu(
  self: FreeParticlesGpu,
  encoder: GPUCommandEncoder,
): boolean {
  if (self.reseedRead !== 'idle') return false;
  encoder.copyBufferToBuffer(self.reseeds, 0, self.reseedsRead, 0, 4);
  encoder.clearBuffer(self.reseeds);
  self.reseedRead = 'pending';
  return true;
}

/** R416: map the flag copied this frame; `onHit` runs when a particle was re-seeded. */
export function afterSubmitReseedFreeParticlesGpu(self: FreeParticlesGpu, onHit: () => void): void {
  if (self.reseedRead !== 'pending') return;
  self.reseedRead = 'mapping';
  const read = self.reseedsRead;
  read.mapAsync(MAP_MODE_READ).then(
    () => {
      const v = new Uint32Array(read.getMappedRange(), 0, 1)[0] ?? 0;
      read.unmap();
      self.reseedRead = 'idle';
      if (v !== 0) {
        self.reseedHits++;
        onHit();
      }
    },
    () => {
      // device lost / destroyed: this object is dropped with its device
      self.reseedRead = 'idle';
    },
  );
}

/** Release the buffers (the device is the host's to destroy). */
export function disposeFreeParticlesGpu(self: FreeParticlesGpu): void {
  self.particles.destroy();
  self.spawn.destroy();
  self.reseeds.destroy();
  self.reseedsRead.destroy();
  self.params.destroy();
  self.worldBuffer?.destroy();
}
