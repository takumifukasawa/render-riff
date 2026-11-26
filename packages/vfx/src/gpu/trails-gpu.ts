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

export class TrailsGpu {
  private readonly extLayout: GPUBindGroupLayout;
  private readonly prepLayout: GPUBindGroupLayout;
  private readonly renderLayout: GPUBindGroupLayout;
  private readonly ev: [GPUBuffer, GPUBuffer];
  private readonly state: GPUBuffer;
  private readonly points: GPUBuffer;
  private readonly statsRead: GPUBuffer;
  private readonly prepP: GPUComputePipeline;
  private readonly consumeP: GPUComputePipeline;
  private readonly sweepP: GPUComputePipeline;
  private renderP: { key: string; pipeline: GPURenderPipeline } | null = null;
  /** ext[p]: events are written into ev[p], consumed from ev[1 - p]. */
  private ext: [GPUBindGroup, GPUBindGroup];
  private prep: [GPUBindGroup, GPUBindGroup];
  private renderBind: { camera: GPUBuffer; group: GPUBindGroup } | null = null;
  private parity = 1;
  private copied = false;
  private mapping = false;
  private dead = false;
  private stats: TrailsStats;

  constructor(
    private readonly device: GPUDevice,
    private readonly label: string,
    readonly shaders: TrailShaders,
    private readonly laneBuf: GPUBuffer,
    private readonly args: GPUBuffer,
  ) {
    const c = shaders.config;
    const S = GPUBufferUsage.STORAGE;
    const D = GPUBufferUsage.COPY_DST;
    const buf = (name: string, size: number, usage: number) =>
      device.createBuffer({ label: `${label} ${name}`, size, usage });
    this.ev = [
      buf('events A', eventBufferBytes(c.eventCapacity), S | D | GPUBufferUsage.COPY_SRC),
      buf('events B', eventBufferBytes(c.eventCapacity), S | D | GPUBufferUsage.COPY_SRC),
    ];
    this.state = buf('strip state', stripStateBytes(c.stripCount), S | D | GPUBufferUsage.COPY_SRC);
    this.points = buf('strip points', stripPointsBytes(c), S | D);
    this.statsRead = buf('trails stats', 16, GPUBufferUsage.MAP_READ | D);
    this.stats = { strips: 0, stripCapacity: c.stripCount, events: 0, dropped: 0 };

    // Strip state: free = n, freeList[i] = n - 1 - i (trails.ts StripPoolSim mirrors this).
    const o = stripStateOffsets(c.stripCount);
    const init = new Uint32Array(stripStateBytes(c.stripCount) / 4);
    init[o.free / 4] = c.stripCount;
    for (let i = 0; i < c.stripCount; i++) init[o.freeList / 4 + i] = c.stripCount - 1 - i;
    device.queue.writeBuffer(this.state, 0, init);

    const sto = (
      binding: number,
      visibility: number,
      readOnly = false,
    ): GPUBindGroupLayoutEntry => ({
      binding,
      visibility,
      buffer: { type: readOnly ? 'read-only-storage' : 'storage' },
    });
    const uni = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({
      binding,
      visibility,
      buffer: { type: 'uniform' },
    });
    this.extLayout = device.createBindGroupLayout({
      label: `${label} trails ext`,
      entries: [
        sto(TB.evW, C),
        sto(TB.evR, C),
        sto(TB.stripState, C),
        sto(TB.stripPoints, C),
        uni(TB.lane, C),
      ],
    });
    this.prepLayout = device.createBindGroupLayout({
      label: `${label} trails prep`,
      entries: [sto(TB_PREP.evW, C), sto(TB_PREP.evR, C), sto(TB_PREP.args, C)],
    });
    this.renderLayout = device.createBindGroupLayout({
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
    this.prepP = compute('evPrepare', shaders.evPrepare, this.prepLayout);
    this.consumeP = compute('consume', shaders.consume, this.extLayout);
    this.sweepP = compute('sweep', shaders.sweep, this.extLayout);
    const prepGroup = (w: GPUBuffer, r: GPUBuffer) =>
      device.createBindGroup({
        layout: this.prepLayout,
        entries: [
          { binding: TB_PREP.evW, resource: { buffer: w } },
          { binding: TB_PREP.evR, resource: { buffer: r } },
          { binding: TB_PREP.args, resource: { buffer: this.args } },
        ],
      });
    this.prep = [prepGroup(this.ev[0], this.ev[1]), prepGroup(this.ev[1], this.ev[0])];
    const extGroup = (w: GPUBuffer, r: GPUBuffer) =>
      device.createBindGroup({
        layout: this.extLayout,
        entries: [
          { binding: TB.evW, resource: { buffer: w } },
          { binding: TB.evR, resource: { buffer: r } },
          { binding: TB.stripState, resource: { buffer: this.state } },
          { binding: TB.stripPoints, resource: { buffer: this.points } },
          { binding: TB.lane, resource: { buffer: this.laneBuf } },
        ],
      });
    this.ext = [extGroup(this.ev[0], this.ev[1]), extGroup(this.ev[1], this.ev[0])];
  }

  getStats(): TrailsStats {
    return { ...this.stats };
  }

  /** Start of the lane's compute pass: swap the event buffers and prepare the consumer args. */
  beginFrame(pass: GPUComputePassEncoder): void {
    this.parity = 1 - this.parity;
    pass.setPipeline(this.prepP);
    pass.setBindGroup(0, this.prep[this.parity]!);
    pass.dispatchWorkgroups(1);
  }

  /**
   * Group-1 layout entries the post / spawn kernels need (bindings TB.*; the lane merges them with
   * its shared buffers, see EXT_GROUP in codegen.ts): post writes events + strip state, spawn only
   * the strip state (AllocStrip). Storage buffer limit: 2 / 1 on top of group 0.
   */
  kernelLayoutEntries(kernel: 'post' | 'spawn'): GPUBindGroupLayoutEntry[] {
    const e = (binding: number): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: C,
      buffer: { type: 'storage' },
    });
    return kernel === 'post' ? [e(TB.evW), e(TB.stripState)] : [e(TB.stripState)];
  }

  /** The matching resources for this frame's event-buffer parity (evW swaps every frame). */
  kernelResources(kernel: 'post' | 'spawn'): { binding: number; buffer: GPUBuffer }[] {
    const st = { binding: TB.stripState, buffer: this.state };
    return kernel === 'post' ? [{ binding: TB.evW, buffer: this.ev[this.parity]! }, st] : [st];
  }

  /** Consume last frame's events into the strip rings (after post). */
  consume(pass: GPUComputePassEncoder): void {
    pass.setPipeline(this.consumeP);
    pass.setBindGroup(0, this.ext[this.parity]!);
    pass.dispatchWorkgroupsIndirect(this.args, ARGS.consume);
  }

  /** Return finished strips to the free stack (after spawn). */
  sweep(pass: GPUComputePassEncoder): void {
    pass.setPipeline(this.sweepP);
    pass.setBindGroup(0, this.ext[this.parity]!);
    pass.dispatchWorkgroups(Math.ceil(this.shaders.config.stripCount / TRAIL_WORKGROUP));
  }

  private renderPipeline(t: FrameTargets): GPURenderPipeline {
    const key = `${t.colorFormat}/${t.depthFormat}`;
    if (this.renderP?.key === key) return this.renderP.pipeline;
    const module = this.device.createShaderModule({
      label: `${this.label} trails render`,
      code: this.shaders.render,
    });
    const blend: GPUBlendState =
      this.shaders.blend === 'additive'
        ? {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          }
        : {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          };
    const pipeline = this.device.createRenderPipeline({
      label: `${this.label} trails render`,
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.renderLayout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: t.colorFormat, blend }] },
      primitive: { topology: 'triangle-list' },
      // Depth-tested against min(CG, real); additive ribbons never write depth.
      depthStencil: {
        format: t.depthFormat,
        depthWriteEnabled: this.shaders.blend === 'alpha',
        depthCompare: 'less',
      },
    });
    this.renderP = { key, pipeline };
    return pipeline;
  }

  /** The ribbon draw: strips x (points - 1) segments, culled in the vertex shader when unused. */
  encodeDraw(encoder: GPUCommandEncoder, targets: FrameTargets, camera: GPUBuffer): void {
    if (this.renderBind?.camera !== camera) {
      this.renderBind = {
        camera,
        group: this.device.createBindGroup({
          layout: this.renderLayout,
          entries: [
            { binding: TB_RENDER.cam, resource: { buffer: camera } },
            { binding: TB_RENDER.lane, resource: { buffer: this.laneBuf } },
            { binding: TB_RENDER.stripState, resource: { buffer: this.state } },
            { binding: TB_RENDER.stripPoints, resource: { buffer: this.points } },
          ],
        }),
      };
    }
    const rp = beginLoadPass(encoder, targets, `${this.label} trails output`);
    rp.setPipeline(this.renderPipeline(targets));
    rp.setBindGroup(0, this.renderBind.group);
    rp.draw(this.shaders.vertsPerStrip, this.shaders.config.stripCount);
    rp.end();
  }

  /** Counter readback (4 Hz, same cadence as the lane's): free strips + this frame's events. */
  copyStats(encoder: GPUCommandEncoder): void {
    if (this.mapping || this.dead) {
      this.copied = false;
      return;
    }
    // ev[parity] is the buffer written this frame: [count, dropped].
    encoder.copyBufferToBuffer(this.state, 0, this.statsRead, 0, 4);
    encoder.copyBufferToBuffer(this.ev[this.parity]!, 0, this.statsRead, 4, 8);
    this.copied = true;
  }

  afterSubmit(): void {
    if (!this.copied) return;
    this.copied = false;
    this.mapping = true;
    const read = this.statsRead;
    const cap = this.shaders.config.stripCount;
    const evCap = this.shaders.config.eventCapacity;
    read.mapAsync(GPUMapMode.READ).then(
      () => {
        if (this.dead) return;
        const u = new Uint32Array(read.getMappedRange().slice(0));
        read.unmap();
        this.stats.strips = cap - Math.min(u[0] ?? 0, cap);
        this.stats.events = Math.min(u[1] ?? 0, evCap);
        this.stats.dropped = u[2] ?? 0;
        this.mapping = false;
      },
      () => {
        this.mapping = false;
      },
    );
  }

  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    for (const b of [...this.ev, this.state, this.points, this.statsRead]) b.destroy();
  }
}
