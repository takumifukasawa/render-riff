/**
 * Field debug views as an `overlay` pass: a slice heatmap (axis x / y / z, position 0..1 across
 * the box) and wire boxes for cells above a threshold. Driven by the field's ParamSet
 * (`debug.view` default `off` = nothing encoded). Reads the field only through the shared-buffer
 * contract (`field.density` read, `field.grid` read), like any other consumer. Drawn on top
 * (no depth test): it is a debug view. GPU ms in `stats().ms`.
 */
import {
  beginLoadPass,
  type FrameContext,
  type FrameTargets,
  type Pass,
  type SharedResourceRegistry,
  type SharedUse,
  acquireSharedResource,
} from '@render-riff/gpu-pass';
import { FIELD_DENSITY_CONTRACT, FIELD_GRID_CONTRACT } from './layout';
import { FIELD_SLICE_AXES, type FieldParamSet } from './params';
import { DEBUG_WGSL } from './shaders';
import { PassTimers, type TimingSource } from './timer';
import { getParam, paramValues } from '@render-riff/params';

const V = 0x1;
const F = 0x2;

interface Gpu {
  device: GPUDevice;
  layout: GPUBindGroupLayout;
  paramBuf: GPUBuffer;
  pipes: { key: string; slice: GPURenderPipeline; boxes: GPURenderPipeline } | null;
  bind: { key: unknown[]; group: GPUBindGroup } | null;
  timers: PassTimers<'debug'>;
}

export class FieldDebugPass implements Pass {
  readonly name = 'field-debug';
  readonly slot = 'overlay' as const;
  private readonly density: SharedUse;
  private readonly gridUse: SharedUse;
  private gpu: Gpu | null = null;
  private readonly data = new ArrayBuffer(32);
  private active = false;

  constructor(
    shared: SharedResourceRegistry,
    readonly params: FieldParamSet,
  ) {
    this.density = acquireSharedResource(shared, this.name, {
      ...FIELD_DENSITY_CONTRACT,
      access: 'read',
    });
    this.gridUse = acquireSharedResource(shared, this.name, {
      ...FIELD_GRID_CONTRACT,
      access: 'read',
    });
  }

  stats(): { timing: TimingSource; ms: number | null; view: string } {
    return {
      timing: this.gpu?.timers.source ?? 'cpu',
      ms: this.active ? (this.gpu?.timers.ms.debug ?? null) : null,
      view: getParam(this.params, 'debug.view'),
    };
  }

  prepare(ctx: FrameContext): void {
    if (this.gpu?.device !== ctx.device) {
      this.destroy();
      const device = ctx.device;
      this.gpu = {
        device,
        layout: device.createBindGroupLayout({
          label: 'field debug',
          entries: [
            { binding: 0, visibility: V | F, buffer: { type: 'uniform' } },
            { binding: 1, visibility: V | F, buffer: { type: 'uniform' } },
            { binding: 2, visibility: V | F, buffer: { type: 'read-only-storage' } },
            { binding: 3, visibility: V | F, buffer: { type: 'uniform' } },
          ],
        }),
        paramBuf: device.createBuffer({
          label: 'field debug params',
          size: 32,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        }),
        pipes: null,
        bind: null,
        timers: new PassTimers(device, ['debug'], 'field debug'),
      };
    }
    const p = paramValues(this.params);
    const u = new Uint32Array(this.data, 0, 4);
    const f = new Float32Array(this.data, 16, 4);
    u[0] = FIELD_SLICE_AXES.indexOf(p['debug.axis']);
    f[0] = p['debug.position'];
    f[1] = p['debug.threshold'];
    f[2] = p['debug.range'];
    f[3] = p['debug.opacity'];
    this.gpu.device.queue.writeBuffer(this.gpu.paramBuf, 0, this.data);
  }

  private pipelines(g: Gpu, t: FrameTargets) {
    const key = `${t.colorFormat}/${t.depthFormat}`;
    if (g.pipes?.key === key) return g.pipes;
    const module = g.device.createShaderModule({ label: 'field debug', code: DEBUG_WGSL });
    const layout = g.device.createPipelineLayout({ bindGroupLayouts: [g.layout] });
    const blend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    const make = (vs: string, fs: string, topology: GPUPrimitiveTopology) =>
      g.device.createRenderPipeline({
        label: `field debug ${vs}`,
        layout,
        vertex: { module, entryPoint: vs },
        fragment: { module, entryPoint: fs, targets: [{ format: t.colorFormat, blend }] },
        primitive: { topology },
        depthStencil: { format: t.depthFormat, depthWriteEnabled: false, depthCompare: 'always' },
      });
    g.pipes = {
      key,
      slice: make('vsSlice', 'fsSlice', 'triangle-list'),
      boxes: make('vsBoxes', 'fsBoxes', 'line-list'),
    };
    return g.pipes;
  }

  encode(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void {
    const g = this.gpu;
    const view = getParam(this.params, 'debug.view');
    const d = this.density.get();
    const grid = this.gridUse.get();
    this.active = false;
    if (!g || view === 'off' || !d?.buffer || !grid?.buffer) return;
    const key = [ctx.cameraBuffer, d.buffer, grid.buffer];
    if (!g.bind || !g.bind.key.every((k, i) => k === key[i])) {
      g.bind = {
        key,
        group: g.device.createBindGroup({
          layout: g.layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.cameraBuffer } },
            { binding: 1, resource: { buffer: grid.buffer } },
            { binding: 2, resource: { buffer: d.buffer } },
            { binding: 3, resource: { buffer: g.paramBuf } },
          ],
        }),
      };
    }
    const pipes = this.pipelines(g, targets);
    g.timers.beginFrame(performance.now());
    const w = g.timers.writes('debug') as GPURenderPassTimestampWrites | undefined;
    const rp = w
      ? encoder.beginRenderPass({
          label: 'field debug',
          colorAttachments: [{ view: targets.color, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: {
            view: targets.depth,
            depthLoadOp: 'load',
            depthStoreOp: 'store',
          },
          timestampWrites: w,
        })
      : beginLoadPass(encoder, targets, 'field debug');
    rp.setBindGroup(0, g.bind.group);
    if (view === 'slice' || view === 'both') {
      rp.setPipeline(pipes.slice);
      rp.draw(6);
    }
    if (view === 'boxes' || view === 'both') {
      rp.setPipeline(pipes.boxes);
      rp.draw(24, d.elements);
    }
    rp.end();
    g.timers.end('debug');
    g.timers.endFrame(encoder);
    this.active = true;
  }

  afterSubmit(): void {
    this.gpu?.timers.afterSubmit();
  }

  destroy(): void {
    const g = this.gpu;
    if (!g) return;
    g.paramBuf.destroy();
    g.timers.dispose();
    this.gpu = null;
  }

  /** Unregister the shared uses (the pass is gone for good). */
  dispose(): void {
    this.destroy();
    this.density.release();
    this.gridUse.release();
  }
}
