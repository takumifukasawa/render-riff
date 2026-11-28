/**
 * Overlay pass (slot `overlay`) of the stage-3 check view: ground grid + world axes + capture
 * frustum (lines, depth-tested without write, so real foreground hides them) and the T302 depth
 * test pattern (points, no depth: they sit exactly on the real surfaces and would z-fight the
 * background). Points show in the debug `points` view or away from first person, fading in as the
 * background fades out.
 */
import { beginLoadPass, type FrameContext, type FrameTargets, type Pass } from '../pipeline/pass';
import {
  addAxes,
  addFrustum,
  addGrid,
  LINE_VERTEX_FLOATS,
  createLineBuilder,
  vertexCountLineBuilder,
  toFloat32LineBuilder,
} from './geometry';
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
  /**
   * SC02: one ground grid per matrix (the enabled `grid` entities' world matrices; empty = none).
   * Default: one grid at the world origin.
   */
  grids?(): readonly ArrayLike<number>[];
  /** SC02: the capture source entity is on (frustum gizmo + depth test points). Default true. */
  capture?(): boolean;
}
export type OverlayPass = Pass & {
  readonly name: 'check-overlays';
  readonly slot: 'overlay';
  device: GPUDevice | null;
  formats: string;
  lines: GPURenderPipeline | null;
  points: GPURenderPipeline | null;
  lineBuf: GPUBuffer | null;
  gridBuf: GPUBuffer | null;
  linesBind: GPUBindGroup | null;
  pointsBind: GPUBindGroup | null;
  bindKey: string;
  lineCount: number;
  showPoints: boolean;
  readonly inputs: OverlayInputs;
  prepare(ctx: FrameContext): void;
  encode(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void;
  destroy(): void;
};

export function createOverlayPass(inputs: OverlayInputs): OverlayPass {
  const self: OverlayPass = {
    name: 'check-overlays',
    slot: 'overlay' as const,
    device: null,
    formats: '',
    lines: null,
    points: null,
    lineBuf: null,
    gridBuf: null,
    linesBind: null,
    pointsBind: null,
    bindKey: '',
    lineCount: 0,
    showPoints: false,
    inputs,
    prepare: (ctx) => prepareOverlayPass(self, ctx),
    encode: (encoder, targets, ctx) => encodeOverlayPass(self, encoder, targets, ctx),
    destroy: () => destroyOverlayPass(self),
  };
  return self;
}

export function prepareOverlayPass(self: OverlayPass, ctx: FrameContext): void {
  const { device, cam } = ctx;
  if (self.device !== device) {
    destroyOverlayPass(self);
    self.device = device;
    self.lineBuf = device.createBuffer({
      size: MAX_LINE_VERTICES * LINE_VERTEX_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    self.gridBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }
  const formats = `${ctx.colorFormat}/${ctx.depthFormat}`;
  if (!self.lines || self.formats !== formats) {
    const lnMod = device.createShaderModule({ code: LINES_WGSL });
    self.lines = device.createRenderPipeline({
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
    self.points = device.createRenderPipeline({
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
    self.formats = formats;
    self.bindKey = '';
  }
  const key = `${formats}#${ctx.capture.version}`;
  if (self.bindKey !== key) {
    self.linesBind = device.createBindGroup({
      layout: self.lines.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: ctx.cameraBuffer } }],
    });
    self.pointsBind = device.createBindGroup({
      layout: self.points!.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: ctx.cameraBuffer } },
        { binding: 1, resource: ctx.capture.depth },
        { binding: 2, resource: ctx.capture.mask },
        { binding: 3, resource: { buffer: self.gridBuf! } },
      ],
    });
    self.bindKey = key;
  }

  const lb = createLineBuilder();
  const grids = self.inputs.grids?.();
  if (grids) for (const m of grids) addGrid(lb, undefined, undefined, m);
  else addGrid(lb);
  addAxes(lb);
  const capture = self.inputs.capture?.() ?? true;
  const cap = self.inputs.captureIntrinsics();
  if (capture && cam.hasCapture && cap)
    addFrustum(lb, cam.captureCameraToWorld, cap, 1 - cam.firstPersonWeight);
  self.lineCount = Math.min(MAX_LINE_VERTICES, vertexCountLineBuilder(lb));
  device.queue.writeBuffer(
    self.lineBuf!,
    0,
    toFloat32LineBuilder(lb),
    0,
    self.lineCount * LINE_VERTEX_FLOATS,
  );

  const force = self.inputs.forcePoints();
  self.showPoints = capture && (force || cam.firstPersonWeight < 1);
  const gridU = new ArrayBuffer(16);
  new Uint32Array(gridU, 0, 2).set([GRID_COLS, GRID_ROWS]);
  new Float32Array(gridU, 8, 2).set([
    Math.max(1.5, 2 * (globalThis.devicePixelRatio || 1)),
    force ? 1 : 1 - cam.firstPersonWeight,
  ]);
  device.queue.writeBuffer(self.gridBuf!, 0, gridU);
}

export function encodeOverlayPass(
  self: OverlayPass,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  ctx: FrameContext,
): void {
  if (!self.lines || !self.linesBind) return;
  const rp = beginLoadPass(encoder, targets, 'stage3 overlays');
  rp.setPipeline(self.lines);
  rp.setBindGroup(0, self.linesBind);
  rp.setVertexBuffer(0, self.lineBuf!);
  rp.draw(self.lineCount);
  if (self.showPoints && ctx.capture.hasDepth && ctx.cam.hasCapture && self.pointsBind) {
    rp.setPipeline(self.points!);
    rp.setBindGroup(0, self.pointsBind);
    rp.draw(6, GRID_COLS * GRID_ROWS);
  }
  rp.end();
}

export function destroyOverlayPass(self: OverlayPass): void {
  self.lineBuf?.destroy();
  self.gridBuf?.destroy();
  self.lineBuf = null;
  self.gridBuf = null;
  self.lines = null;
  self.points = null;
  self.linesBind = null;
  self.pointsBind = null;
  self.bindKey = '';
  self.device = null;
}
