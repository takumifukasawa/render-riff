/**
 * Overlay pass (slot `overlay`) of the stage-3 check view: ground grid + world axes + capture
 * frustum (lines, depth-tested without write, so real foreground hides them) and the T302 depth
 * test pattern (points, no depth: they sit exactly on the real surfaces and would z-fight the
 * background). Points show in the debug `points` view or away from first person, fading in as the
 * background fades out.
 */
import { beginLoadPass, type FrameContext, type FrameTargets, type Pass } from '../pipeline/pass';
import { addAxes, addFrustum, addGrid, LineBuilder, LINE_VERTEX_FLOATS } from './geometry';
import { LINES_WGSL, POINTS_WGSL } from './shaders';
import type { Intrinsics } from '../camera/conventions';

const GRID_COLS = 128;
const GRID_ROWS = 96;
const MAX_LINE_VERTICES = 2048;

const BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

export interface OverlayInputs {
  /** Intrinsics of the latest capture (frustum gizmo), null before the first frame. */
  captureIntrinsics(): Intrinsics | null;
  /** Debug `points` view forces the test pattern on. */
  forcePoints(): boolean;
}

export class OverlayPass implements Pass {
  readonly name = 'check-overlays';
  readonly slot = 'overlay' as const;
  private device: GPUDevice | null = null;
  private formats = '';
  private lines: GPURenderPipeline | null = null;
  private points: GPURenderPipeline | null = null;
  private lineBuf: GPUBuffer | null = null;
  private gridBuf: GPUBuffer | null = null;
  private linesBind: GPUBindGroup | null = null;
  private pointsBind: GPUBindGroup | null = null;
  private bindKey = '';
  private lineCount = 0;
  private showPoints = false;

  constructor(private readonly inputs: OverlayInputs) {}

  prepare(ctx: FrameContext): void {
    const { device, cam } = ctx;
    if (this.device !== device) {
      this.destroy();
      this.device = device;
      this.lineBuf = device.createBuffer({
        size: MAX_LINE_VERTICES * LINE_VERTEX_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      this.gridBuf = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }
    const formats = `${ctx.colorFormat}/${ctx.depthFormat}`;
    if (!this.lines || this.formats !== formats) {
      const lnMod = device.createShaderModule({ code: LINES_WGSL });
      this.lines = device.createRenderPipeline({
        label: 'stage3 lines',
        layout: 'auto',
        vertex: {
          module: lnMod,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: LINE_VERTEX_FLOATS * 4,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module: lnMod,
          entryPoint: 'fs',
          targets: [{ format: ctx.colorFormat, blend: BLEND }],
        },
        primitive: { topology: 'line-list' },
        depthStencil: { format: ctx.depthFormat, depthWriteEnabled: false, depthCompare: 'less' },
      });
      const ptMod = device.createShaderModule({ code: POINTS_WGSL });
      this.points = device.createRenderPipeline({
        label: 'stage3 depth test pattern',
        layout: 'auto',
        vertex: { module: ptMod, entryPoint: 'vs' },
        fragment: {
          module: ptMod,
          entryPoint: 'fs',
          targets: [{ format: ctx.colorFormat, blend: BLEND }],
        },
        depthStencil: {
          format: ctx.depthFormat,
          depthWriteEnabled: false,
          depthCompare: 'always',
        },
      });
      this.formats = formats;
      this.bindKey = '';
    }
    const key = `${formats}#${ctx.capture.version}`;
    if (this.bindKey !== key) {
      this.linesBind = device.createBindGroup({
        layout: this.lines.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: ctx.cameraBuffer } }],
      });
      this.pointsBind = device.createBindGroup({
        layout: this.points!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: ctx.cameraBuffer } },
          { binding: 1, resource: ctx.capture.depth },
          { binding: 2, resource: ctx.capture.mask },
          { binding: 3, resource: { buffer: this.gridBuf! } },
        ],
      });
      this.bindKey = key;
    }

    const lb = new LineBuilder();
    addGrid(lb);
    addAxes(lb);
    const cap = this.inputs.captureIntrinsics();
    if (cam.hasCapture && cap)
      addFrustum(lb, cam.captureCameraToWorld, cap, 1 - cam.firstPersonWeight);
    this.lineCount = Math.min(MAX_LINE_VERTICES, lb.vertexCount);
    device.queue.writeBuffer(
      this.lineBuf!,
      0,
      lb.toFloat32(),
      0,
      this.lineCount * LINE_VERTEX_FLOATS,
    );

    const force = this.inputs.forcePoints();
    this.showPoints = force || cam.firstPersonWeight < 1;
    const gridU = new ArrayBuffer(16);
    new Uint32Array(gridU, 0, 2).set([GRID_COLS, GRID_ROWS]);
    new Float32Array(gridU, 8, 2).set([
      Math.max(1.5, 2 * (globalThis.devicePixelRatio || 1)),
      force ? 1 : 1 - cam.firstPersonWeight,
    ]);
    device.queue.writeBuffer(this.gridBuf!, 0, gridU);
  }

  encode(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void {
    if (!this.lines || !this.linesBind) return;
    const rp = beginLoadPass(encoder, targets, 'stage3 overlays');
    rp.setPipeline(this.lines);
    rp.setBindGroup(0, this.linesBind);
    rp.setVertexBuffer(0, this.lineBuf!);
    rp.draw(this.lineCount);
    if (this.showPoints && ctx.capture.hasDepth && ctx.cam.hasCapture && this.pointsBind) {
      rp.setPipeline(this.points!);
      rp.setBindGroup(0, this.pointsBind);
      rp.draw(6, GRID_COLS * GRID_ROWS);
    }
    rp.end();
  }

  destroy(): void {
    this.lineBuf?.destroy();
    this.gridBuf?.destroy();
    this.lineBuf = null;
    this.gridBuf = null;
    this.lines = null;
    this.points = null;
    this.linesBind = null;
    this.pointsBind = null;
    this.bindKey = '';
    this.device = null;
  }
}
