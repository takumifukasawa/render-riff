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
import {
  PassTimers,
  type TimingSource,
  createPassTimers,
  beginFramePassTimers,
  writesPassTimers,
  endPassTimers,
  endFramePassTimers,
  afterSubmitPassTimers,
  disposePassTimers,
} from './timer';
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
export type FieldDebugPass = Pass & {
  readonly name: 'field-debug';
  readonly slot: 'overlay';
  readonly density: SharedUse;
  readonly gridUse: SharedUse;
  gpu: Gpu | null;
  readonly data: ArrayBuffer;
  active: boolean;
  readonly params: FieldParamSet;
};

export function createFieldDebugPass(
  shared: SharedResourceRegistry,
  params: FieldParamSet,
): FieldDebugPass {
  const self: FieldDebugPass = {
    name: 'field-debug',
    slot: 'overlay' as const,
    density: acquireSharedResource(shared, 'field-debug', {
      ...FIELD_DENSITY_CONTRACT,
      access: 'read',
    }),
    gridUse: acquireSharedResource(shared, 'field-debug', {
      ...FIELD_GRID_CONTRACT,
      access: 'read',
    }),
    gpu: null,
    data: new ArrayBuffer(32),
    active: false,
    params,
    prepare: (ctx) => prepareFieldDebugPass(self, ctx),
    encode: (encoder, targets, ctx) => encodeFieldDebugPass(self, encoder, targets, ctx),
    afterSubmit: () => afterSubmitFieldDebugPass(self),
    destroy: () => destroyFieldDebugPass(self),
  };
  return self;
}

export function statsFieldDebugPass(self: FieldDebugPass): {
  timing: TimingSource;
  ms: number | null;
  view: string;
} {
  return {
    timing: self.gpu?.timers.source ?? 'cpu',
    ms: self.active ? (self.gpu?.timers.ms.debug ?? null) : null,
    view: getParam(self.params, 'debug.view'),
  };
}

export function prepareFieldDebugPass(self: FieldDebugPass, ctx: FrameContext): void {
  if (self.gpu?.device !== ctx.device) {
    destroyFieldDebugPass(self);
    const device = ctx.device;
    self.gpu = {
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
      timers: createPassTimers(device, ['debug'], 'field debug'),
    };
  }
  const p = paramValues(self.params);
  const u = new Uint32Array(self.data, 0, 4);
  const f = new Float32Array(self.data, 16, 4);
  u[0] = FIELD_SLICE_AXES.indexOf(p['debug.axis']);
  f[0] = p['debug.position'];
  f[1] = p['debug.threshold'];
  f[2] = p['debug.range'];
  f[3] = p['debug.opacity'];
  self.gpu.device.queue.writeBuffer(self.gpu.paramBuf, 0, self.data);
}

function pipelinesFieldDebugPass(self: FieldDebugPass, g: Gpu, t: FrameTargets) {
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

export function encodeFieldDebugPass(
  self: FieldDebugPass,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  ctx: FrameContext,
): void {
  const g = self.gpu;
  const view = getParam(self.params, 'debug.view');
  const d = self.density.get();
  const grid = self.gridUse.get();
  self.active = false;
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
  const pipes = pipelinesFieldDebugPass(self, g, targets);
  beginFramePassTimers(g.timers, performance.now());
  const w = writesPassTimers(g.timers, 'debug') as GPURenderPassTimestampWrites | undefined;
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
  endPassTimers(g.timers, 'debug');
  endFramePassTimers(g.timers, encoder);
  self.active = true;
}

export function afterSubmitFieldDebugPass(self: FieldDebugPass): void {
  if (self.gpu) afterSubmitPassTimers(self.gpu.timers);
}

export function destroyFieldDebugPass(self: FieldDebugPass): void {
  const g = self.gpu;
  if (!g) return;
  g.paramBuf.destroy();
  disposePassTimers(g.timers);
  self.gpu = null;
}

/** Unregister the shared uses (the pass is gone for good). */
export function disposeFieldDebugPass(self: FieldDebugPass): void {
  destroyFieldDebugPass(self);
  self.density.release();
  self.gridUse.release();
}
