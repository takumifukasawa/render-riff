/**
 * Background pass (slot `background`): full-screen real colour + projected LiDAR depth, depth
 * LEqual + write, stochastic discard (shaders.ts BACKGROUND_WGSL). Inputs only through the
 * FrameContext / FrameTargets (pipeline/pass.ts); owns its pipeline, params buffer and bind group.
 */
import { beginLoadPass, type FrameContext, type FrameTargets, type Pass } from '../pipeline/pass';
import { BG_PARAMS_BYTES, packBackgroundParams, type BackgroundParamSet } from './params';
import { BACKGROUND_WGSL } from './shaders';
import { paramValues } from '@render-riff/params';

export class BackgroundPass implements Pass {
  readonly name = 'background';
  readonly slot = 'background' as const;
  private device: GPUDevice | null = null;
  private pipeline: GPURenderPipeline | null = null;
  private formats = '';
  private sampler: GPUSampler | null = null;
  private paramsBuf: GPUBuffer | null = null;
  private bind: GPUBindGroup | null = null;
  private bindKey = '';
  private readonly paramsData = new ArrayBuffer(BG_PARAMS_BYTES);

  /** `params` is read every frame (live values; MIDI / presets / keys change the set). */
  constructor(readonly params: BackgroundParamSet) {}

  prepare(ctx: FrameContext): void {
    const { device } = ctx;
    if (this.device !== device) {
      this.destroy();
      this.device = device;
      this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      this.paramsBuf = device.createBuffer({
        size: BG_PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }
    const formats = `${ctx.colorFormat}/${ctx.depthFormat}`;
    if (!this.pipeline || this.formats !== formats) {
      const module = device.createShaderModule({ code: BACKGROUND_WGSL });
      this.pipeline = device.createRenderPipeline({
        label: 'stage3 background',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: ctx.colorFormat }] },
        depthStencil: {
          format: ctx.depthFormat,
          depthWriteEnabled: true,
          depthCompare: 'less-equal',
        },
      });
      this.formats = formats;
      this.bindKey = '';
    }
    const key = `${formats}#${ctx.capture.version}`;
    if (this.bindKey !== key || !this.bind) {
      const c = ctx.capture;
      this.bind = device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: ctx.cameraBuffer } },
          { binding: 1, resource: c.rgb },
          { binding: 2, resource: this.sampler! },
          { binding: 3, resource: c.depth },
          { binding: 4, resource: c.mask },
          { binding: 5, resource: c.confidence },
          { binding: 6, resource: { buffer: this.paramsBuf! } },
        ],
      });
      this.bindKey = key;
    }
    device.queue.writeBuffer(
      this.paramsBuf!,
      0,
      packBackgroundParams(paramValues(this.params), 0, this.paramsData),
    );
  }

  encode(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void {
    const { cam, capture } = ctx;
    // no image yet, or fully third person: nothing real to draw (and no depth to write)
    if (!(capture.hasRgb && cam.hasCapture) || cam.firstPersonWeight <= 0) return;
    if (!this.pipeline || !this.bind) return;
    const rp = beginLoadPass(encoder, targets, 'stage3 background');
    rp.setPipeline(this.pipeline);
    rp.setBindGroup(0, this.bind);
    rp.draw(3);
    rp.end();
  }

  destroy(): void {
    this.paramsBuf?.destroy();
    this.paramsBuf = null;
    this.pipeline = null;
    this.bind = null;
    this.bindKey = '';
    this.device = null;
  }
}
