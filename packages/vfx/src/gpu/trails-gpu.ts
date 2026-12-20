/**
 * GPU side of the event / strip extension of a lane (model: trails.ts, WGSL: trails-codegen.ts):
 * two event buffers (ping-pong), the strip state (free stack + per-strip records), the strip
 * point rings, the evPrepare / consume / sweep kernels and the ribbon draw. `LaneGpu` owns one
 * when the effect's output is `OutputStrip` and calls it at fixed points of its compute pass.
 */
import { beginLoadPass, type FrameTargets } from '@render-riff/gpu-pass';
import { ARGS } from '../layout';
import {
  eventBufferBytes,
  stripPointsBytes,
  stripStateBytes,
  stripStateOffsets,
  TRAIL_WORKGROUP,
} from '../trails';
import { TB, TB_PREP, TB_RENDER, type TrailShaders } from '../trails-codegen';

const C = 0x4; // GPUShaderStage.COMPUTE
const V = 0x1; // GPUShaderStage.VERTEX

export interface TrailsStats {
  /** Strips currently allocated (heads alive + draining trails). */
  strips: number | null;
  stripCapacity: number;
  /** Events appended last frame (clamped to capacity). */
  events: number | null;
  /** Events dropped last frame (event buffer full). */
  dropped: number | null;
}
export type TrailsGpu = {
  extLayout: GPUBindGroupLayout;
  prepLayout: GPUBindGroupLayout;
  renderLayout: GPUBindGroupLayout;
  ev: [GPUBuffer, GPUBuffer];
  state: GPUBuffer;
  points: GPUBuffer;
  statsRead: GPUBuffer;
  prepP: GPUComputePipeline;
  consumeP: GPUComputePipeline;
  sweepP: GPUComputePipeline;
  renderP: { key: string; pipeline: GPURenderPipeline } | null;
  /** ext[p]: events are written into ev[p], consumed from ev[1 - p]. */
  ext: [GPUBindGroup, GPUBindGroup];
  prep: [GPUBindGroup, GPUBindGroup];
  renderBind: { camera: GPUBuffer; group: GPUBindGroup } | null;
  parity: number;
  copied: boolean;
  mapping: boolean;
  dead: boolean;
  stats: TrailsStats;
  readonly device: GPUDevice;
  readonly label: string;
  readonly shaders: TrailShaders;
  readonly laneBuf: GPUBuffer;
  readonly args: GPUBuffer;
};

export function createTrailsGpu(
  device: GPUDevice,
  label: string,
  shaders: TrailShaders,
  laneBuf: GPUBuffer,
  args: GPUBuffer,
): TrailsGpu {
  const self = {
    renderP: null,
    renderBind: null,
    parity: 1,
    copied: false,
    mapping: false,
    dead: false,
    device,
    label,
    shaders,
    laneBuf,
    args,
  } as TrailsGpu;
  const c = shaders.config;
  const S = GPUBufferUsage.STORAGE;
  const D = GPUBufferUsage.COPY_DST;
  const buf = (name: string, size: number, usage: number) =>
    device.createBuffer({ label: `${label} ${name}`, size, usage });
  self.ev = [
    buf('events A', eventBufferBytes(c.eventCapacity), S | D | GPUBufferUsage.COPY_SRC),
    buf('events B', eventBufferBytes(c.eventCapacity), S | D | GPUBufferUsage.COPY_SRC),
  ];
  self.state = buf('strip state', stripStateBytes(c.stripCount), S | D | GPUBufferUsage.COPY_SRC);
  self.points = buf('strip points', stripPointsBytes(c), S | D);
  self.statsRead = buf('trails stats', 16, GPUBufferUsage.MAP_READ | D);
  self.stats = { strips: 0, stripCapacity: c.stripCount, events: 0, dropped: 0 };
  const o = stripStateOffsets(c.stripCount);
  const init = new Uint32Array(stripStateBytes(c.stripCount) / 4);
  init[o.free / 4] = c.stripCount;
  for (let i = 0; i < c.stripCount; i++) init[o.freeList / 4 + i] = c.stripCount - 1 - i;
  device.queue.writeBuffer(self.state, 0, init);
  const sto = (binding: number, visibility: number, readOnly = false): GPUBindGroupLayoutEntry => ({
    binding,
    visibility,
    buffer: { type: readOnly ? 'read-only-storage' : 'storage' },
  });
  const uni = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({
    binding,
    visibility,
    buffer: { type: 'uniform' },
  });
  self.extLayout = device.createBindGroupLayout({
    label: `${label} trails ext`,
    entries: [
      sto(TB.evW, C),
      sto(TB.evR, C),
      sto(TB.stripState, C),
      sto(TB.stripPoints, C),
      uni(TB.lane, C),
    ],
  });
  self.prepLayout = device.createBindGroupLayout({
    label: `${label} trails prep`,
    entries: [sto(TB_PREP.evW, C), sto(TB_PREP.evR, C), sto(TB_PREP.args, C)],
  });
  self.renderLayout = device.createBindGroupLayout({
    label: `${label} trails render`,
    entries: [
      uni(TB_RENDER.cam, V),
      uni(TB_RENDER.lane, V),
      sto(TB_RENDER.stripState, V, true),
      sto(TB_RENDER.stripPoints, V, true),
    ],
  });
  const compute = (name: string, code: string, layout: GPUBindGroupLayout) =>
    device.createComputePipeline({
      label: `${label} trails ${name}`,
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: {
        module: device.createShaderModule({ label: `${label} trails ${name}`, code }),
        entryPoint: 'main',
      },
    });
  self.prepP = compute('evPrepare', shaders.evPrepare, self.prepLayout);
  self.consumeP = compute('consume', shaders.consume, self.extLayout);
  self.sweepP = compute('sweep', shaders.sweep, self.extLayout);
  const prepGroup = (w: GPUBuffer, r: GPUBuffer) =>
    device.createBindGroup({
      layout: self.prepLayout,
      entries: [
        { binding: TB_PREP.evW, resource: { buffer: w } },
        { binding: TB_PREP.evR, resource: { buffer: r } },
        { binding: TB_PREP.args, resource: { buffer: self.args } },
      ],
    });
  self.prep = [prepGroup(self.ev[0], self.ev[1]), prepGroup(self.ev[1], self.ev[0])];
  const extGroup = (w: GPUBuffer, r: GPUBuffer) =>
    device.createBindGroup({
      layout: self.extLayout,
      entries: [
        { binding: TB.evW, resource: { buffer: w } },
        { binding: TB.evR, resource: { buffer: r } },
        { binding: TB.stripState, resource: { buffer: self.state } },
        { binding: TB.stripPoints, resource: { buffer: self.points } },
        { binding: TB.lane, resource: { buffer: self.laneBuf } },
      ],
    });
  self.ext = [extGroup(self.ev[0], self.ev[1]), extGroup(self.ev[1], self.ev[0])];
  return self;
}

export function getStatsTrailsGpu(self: TrailsGpu): TrailsStats {
  return { ...self.stats };
}

/** Start of the lane's compute pass: swap the event buffers and prepare the consumer args. */
export function beginFrameTrailsGpu(self: TrailsGpu, pass: GPUComputePassEncoder): void {
  self.parity = 1 - self.parity;
  pass.setPipeline(self.prepP);
  pass.setBindGroup(0, self.prep[self.parity]!);
  pass.dispatchWorkgroups(1);
}

/**
 * Group-1 layout entries the post / spawn kernels need (bindings TB.*; the lane merges them with
 * its shared buffers, see EXT_GROUP in codegen.ts): post writes events + strip state, spawn only
 * the strip state (AllocStrip). Storage buffer limit: 2 / 1 on top of group 0.
 */
export function kernelLayoutEntriesTrailsGpu(
  self: TrailsGpu,
  kernel: 'post' | 'spawn',
): GPUBindGroupLayoutEntry[] {
  const e = (binding: number): GPUBindGroupLayoutEntry => ({
    binding,
    visibility: C,
    buffer: { type: 'storage' },
  });
  return kernel === 'post' ? [e(TB.evW), e(TB.stripState)] : [e(TB.stripState)];
}

/** The matching resources for this frame's event-buffer parity (evW swaps every frame). */
export function kernelResourcesTrailsGpu(
  self: TrailsGpu,
  kernel: 'post' | 'spawn',
): { binding: number; buffer: GPUBuffer }[] {
  const st = { binding: TB.stripState, buffer: self.state };
  return kernel === 'post' ? [{ binding: TB.evW, buffer: self.ev[self.parity]! }, st] : [st];
}

/** Consume last frame's events into the strip rings (after post). */
export function consumeTrailsGpu(self: TrailsGpu, pass: GPUComputePassEncoder): void {
  pass.setPipeline(self.consumeP);
  pass.setBindGroup(0, self.ext[self.parity]!);
  pass.dispatchWorkgroupsIndirect(self.args, ARGS.consume);
}

/** Return finished strips to the free stack (after spawn). */
export function sweepTrailsGpu(self: TrailsGpu, pass: GPUComputePassEncoder): void {
  pass.setPipeline(self.sweepP);
  pass.setBindGroup(0, self.ext[self.parity]!);
  pass.dispatchWorkgroups(Math.ceil(self.shaders.config.stripCount / TRAIL_WORKGROUP));
}

function renderPipelineTrailsGpu(self: TrailsGpu, t: FrameTargets): GPURenderPipeline {
  const key = `${t.colorFormat}/${t.depthFormat}`;
  if (self.renderP?.key === key) return self.renderP.pipeline;
  const module = self.device.createShaderModule({
    label: `${self.label} trails render`,
    code: self.shaders.render,
  });
  const blend: GPUBlendState =
    self.shaders.blend === 'additive'
      ? {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
        }
      : {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        };
  const pipeline = self.device.createRenderPipeline({
    label: `${self.label} trails render`,
    layout: self.device.createPipelineLayout({ bindGroupLayouts: [self.renderLayout] }),
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: t.colorFormat, blend }] },
    primitive: { topology: 'triangle-list' },
    // Depth-tested against min(CG, real); additive ribbons never write depth.
    depthStencil: {
      format: t.depthFormat,
      depthWriteEnabled: self.shaders.blend === 'alpha',
      depthCompare: 'less',
    },
  });
  self.renderP = { key, pipeline };
  return pipeline;
}

/** The ribbon draw: strips x (points - 1) segments, culled in the vertex shader when unused. */
export function encodeDrawTrailsGpu(
  self: TrailsGpu,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  camera: GPUBuffer,
): void {
  if (self.renderBind?.camera !== camera) {
    self.renderBind = {
      camera,
      group: self.device.createBindGroup({
        layout: self.renderLayout,
        entries: [
          { binding: TB_RENDER.cam, resource: { buffer: camera } },
          { binding: TB_RENDER.lane, resource: { buffer: self.laneBuf } },
          { binding: TB_RENDER.stripState, resource: { buffer: self.state } },
          { binding: TB_RENDER.stripPoints, resource: { buffer: self.points } },
        ],
      }),
    };
  }
  const rp = beginLoadPass(encoder, targets, `${self.label} trails output`);
  rp.setPipeline(renderPipelineTrailsGpu(self, targets));
  rp.setBindGroup(0, self.renderBind.group);
  rp.draw(self.shaders.vertsPerStrip, self.shaders.config.stripCount);
  rp.end();
}

/** Counter readback (4 Hz, same cadence as the lane's): free strips + this frame's events. */
export function copyStatsTrailsGpu(self: TrailsGpu, encoder: GPUCommandEncoder): void {
  if (self.mapping || self.dead) {
    self.copied = false;
    return;
  }
  // ev[parity] is the buffer written this frame: [count, dropped].
  encoder.copyBufferToBuffer(self.state, 0, self.statsRead, 0, 4);
  encoder.copyBufferToBuffer(self.ev[self.parity]!, 0, self.statsRead, 4, 8);
  self.copied = true;
}

export function afterSubmitTrailsGpu(self: TrailsGpu): void {
  if (!self.copied) return;
  self.copied = false;
  self.mapping = true;
  const read = self.statsRead;
  const cap = self.shaders.config.stripCount;
  const evCap = self.shaders.config.eventCapacity;
  read.mapAsync(GPUMapMode.READ).then(
    () => {
      if (self.dead) return;
      const u = new Uint32Array(read.getMappedRange().slice(0));
      read.unmap();
      self.stats.strips = cap - Math.min(u[0] ?? 0, cap);
      self.stats.events = Math.min(u[1] ?? 0, evCap);
      self.stats.dropped = u[2] ?? 0;
      self.mapping = false;
    },
    () => {
      self.mapping = false;
    },
  );
}

export function disposeTrailsGpu(self: TrailsGpu): void {
  if (self.dead) return;
  self.dead = true;
  for (const b of [...self.ev, self.state, self.points, self.statsRead]) b.destroy();
}
