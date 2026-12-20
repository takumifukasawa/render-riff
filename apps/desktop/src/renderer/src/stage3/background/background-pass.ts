/**
 * Background pass (slot `background`): full-screen real colour + projected LiDAR depth, depth
 * LEqual + write, stochastic discard (shaders.ts BACKGROUND_WGSL). Inputs only through the
 * FrameContext / FrameTargets (pipeline/pass.ts); owns its pipeline, params buffer and bind group.
 */
import { beginLoadPass, type FrameContext, type FrameTargets, type Pass } from '../pipeline/pass';
import { beginGBufferPass, gbufferColorTargets } from '@render-riff/gpu-pass';
import { BG_PARAMS_BYTES, packBackgroundParams, type BackgroundParamSet } from './params';
import { BACKGROUND_GBUFFER_WGSL, BACKGROUND_WGSL } from './shaders';
import { paramValues } from '@render-riff/params';
export type BackgroundPass = Pass & {
  readonly name: 'background';
  readonly slot: 'background';
  device: GPUDevice | null;
  pipeline: GPURenderPipeline | null;
  formats: string;
  sampler: GPUSampler | null;
  paramsBuf: GPUBuffer | null;
  bind: GPUBindGroup | null;
  bindKey: string;
  /** T414: the pipeline writes the G-buffer too (unlit id); null = not built yet. */
  gbuffer: boolean | null;
  /** T414: the host's views have a G-buffer (deferred host): write the unlit id into it. */
  readonly wantGBuffer: boolean;
  readonly paramsData: ArrayBuffer;
  readonly params: BackgroundParamSet;
  prepare(ctx: FrameContext): void;
  encode(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void;
  destroy(): void;
};

export function createBackgroundPass(
  params: BackgroundParamSet,
  o: { gbuffer?: boolean } = {},
): BackgroundPass {
  const self: BackgroundPass = {
    name: 'background',
    slot: 'background' as const,
    device: null,
    pipeline: null,
    formats: '',
    sampler: null,
    paramsBuf: null,
    bind: null,
    bindKey: '',
    gbuffer: null,
    wantGBuffer: o.gbuffer ?? false,
    paramsData: new ArrayBuffer(BG_PARAMS_BYTES),
    params,
    prepare: (ctx) => prepareBackgroundPass(self, ctx),
    encode: (encoder, targets, ctx) => encodeBackgroundPass(self, encoder, targets, ctx),
    destroy: () => destroyBackgroundPass(self),
  };
  return self;
}

export function prepareBackgroundPass(self: BackgroundPass, ctx: FrameContext): void {
  const { device } = ctx;
  if (self.device !== device) {
    destroyBackgroundPass(self);
    self.device = device;
    self.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    self.paramsBuf = device.createBuffer({
      size: BG_PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }
  const formats = `${ctx.colorFormat}/${ctx.depthFormat}`;
  // the host says whether the views have a G-buffer (deferred) through `gbuffer` (T414)
  const gbuffer = self.wantGBuffer;
  if (!self.pipeline || self.formats !== formats || self.gbuffer !== gbuffer) {
    const module = device.createShaderModule({
      code: gbuffer ? BACKGROUND_GBUFFER_WGSL : BACKGROUND_WGSL,
    });
    self.pipeline = device.createRenderPipeline({
      label: 'stage3 background',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: gbuffer ? gbufferColorTargets(ctx.colorFormat) : [{ format: ctx.colorFormat }],
      },
      depthStencil: {
        format: ctx.depthFormat,
        depthWriteEnabled: true,
        depthCompare: 'less-equal',
      },
    });
    self.formats = formats;
    self.gbuffer = gbuffer;
    self.bindKey = '';
  }
  const key = `${formats}#${ctx.capture.version}`;
  if (self.bindKey !== key || !self.bind) {
    const c = ctx.capture;
    self.bind = device.createBindGroup({
      layout: self.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: ctx.cameraBuffer } },
        { binding: 1, resource: c.rgb },
        { binding: 2, resource: self.sampler! },
        { binding: 3, resource: c.depth },
        { binding: 4, resource: c.mask },
        { binding: 5, resource: c.confidence },
        { binding: 6, resource: { buffer: self.paramsBuf! } },
      ],
    });
    self.bindKey = key;
  }
  device.queue.writeBuffer(
    self.paramsBuf!,
    0,
    packBackgroundParams(paramValues(self.params), 0, self.paramsData),
  );
}

export function encodeBackgroundPass(
  self: BackgroundPass,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  ctx: FrameContext,
): void {
  const { cam, capture } = ctx;
  // no image yet, or fully third person: nothing real to draw (and no depth to write)
  if (!(capture.hasRgb && cam.hasCapture) || cam.firstPersonWeight <= 0) return;
  if (!self.pipeline || !self.bind) return;
  if (self.gbuffer !== !!targets.gbuffer) return; // pipeline of the other kind: next frame
  const rp = targets.gbuffer
    ? beginGBufferPass(encoder, targets, 'stage3 background')
    : beginLoadPass(encoder, targets, 'stage3 background');
  rp.setPipeline(self.pipeline);
  rp.setBindGroup(0, self.bind);
  rp.draw(3);
  rp.end();
}

export function destroyBackgroundPass(self: BackgroundPass): void {
  self.paramsBuf?.destroy();
  self.paramsBuf = null;
  self.pipeline = null;
  self.bind = null;
  self.bindKey = '';
  self.device = null;
}
