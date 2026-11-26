/**
 * Stage-3 camera check view (imperative, outside React): its own canvas on the Engine's GPU device,
 * driven by a CameraRig. Passes: capture RGB background (faded by firstPersonWeight), world grid +
 * axes + capture frustum (lines), depth test-pattern points. Later stage-3 passes (particles, grid)
 * replace the test pattern and reuse the Camera uniform block.
 *
 * Capture frames: latest-only (LatestScheduler). After the RGB is decoded, depth/mask are uploaded
 * and the pose is pushed to the rig, so pose, RGB and depth of one frame id go live together.
 * `stop()` releases every GPU resource and the subscription.
 */
import { sectionAsFloat32, type DecodedSection, type FrameMeta } from '@render-riff/frame-format';
import type { CapturedFrame, CaptureSource } from '../../capture/capture-source';
import { decodeJpeg, DEFAULT_DECODER } from '../../capture/view/jpeg';
import { LatestScheduler } from '../../capture/view/latest-scheduler';
import { isSaneSection, isSaneSize } from '../../capture/view/limits';
import { CameraRig, type CameraMode } from '../camera/camera-rig';
import { assertArkitConventions } from '../camera/conventions';
import type { UvAffine } from '../camera/projection';
import { CAMERA_UNIFORM_BYTES, packCamera } from '../camera/uniforms';
import { addAxes, addFrustum, addGrid, LineBuilder, LINE_VERTEX_FLOATS } from './geometry';
import { attachInput } from './input';
import { BACKGROUND_WGSL, LINES_WGSL, POINTS_WGSL } from './shaders';
import type { CaptureTextures, Stage3Pass } from '../pass';

const GRID_COLS = 128;
const GRID_ROWS = 96;
const MAX_LINE_VERTICES = 2048;

export interface Stage3ViewState {
  mode: CameraMode;
  firstPersonWeight: number;
  framesShown: number;
  lastFrameId: number | null;
  error: string | null;
}

export interface Stage3ViewOptions {
  canvas: HTMLCanvasElement;
  source: CaptureSource | null;
  getDevice: () => GPUDevice | null;
  rig?: CameraRig;
  /**
   * Per-frame orientation: display (oriented image) uv -> sensor uv, row-major 2x3. Shaped for
   * T301's `orientationUvTransform(meta)` (apps/desktop/src/shared/orientation.ts); default identity.
   */
  uvTransformFor?: (meta: FrameMeta) => UvAffine;
  /** Extra passes (stage3/pass.ts), encoded after the view's own render pass (T304: VFX lanes). */
  passes?: readonly Stage3Pass[];
  /** Draw the depth test-pattern points (default true; a function is read every frame). */
  showTestPattern?: boolean | (() => boolean);
}

interface Gpu {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  camBuf: GPUBuffer;
  gridBuf: GPUBuffer;
  lineBuf: GPUBuffer;
  sampler: GPUSampler;
  bg: GPURenderPipeline;
  lines: GPURenderPipeline;
  points: GPURenderPipeline;
  linesBind: GPUBindGroup;
  rgb: GPUTexture;
  depth: GPUTexture;
  mask: GPUTexture;
  confidence: GPUTexture;
  depthBuffer: GPUTexture | null;
  bgBind: GPUBindGroup | null;
  pointsBind: GPUBindGroup | null;
}

function section(f: CapturedFrame, name: string): DecodedSection | undefined {
  return f.sections.find((s) => s.name === name);
}

const BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

export class Stage3View {
  readonly rig: CameraRig;
  private gpu: Gpu | null = null;
  private raf: number | null = null;
  private lastT: number | null = null;
  private detachInput: (() => void) | null = null;
  private unsub: (() => void) | null = null;
  private readonly scheduler: LatestScheduler<CapturedFrame>;
  private readonly camData = new Float32Array(CAMERA_UNIFORM_BYTES / 4);
  private hasRgb = false;
  private hasDepth = false;
  private hasConfidence = false;
  private hasMask = false;
  private state: Stage3ViewState = {
    mode: 'phone',
    firstPersonWeight: 0,
    framesShown: 0,
    lastFrameId: null,
    error: null,
  };

  constructor(private readonly o: Stage3ViewOptions) {
    this.rig = o.rig ?? new CameraRig();
    this.scheduler = new LatestScheduler<CapturedFrame>({ process: (f) => this.ingest(f) });
  }

  getState(): Stage3ViewState {
    return { ...this.state, mode: this.rig.mode };
  }

  start(): void {
    if (this.raf !== null) return;
    this.scheduler.start();
    this.unsub = this.o.source?.onFrame((f) => this.scheduler.push(f)) ?? null;
    this.detachInput = attachInput(this.o.canvas, this.rig, () => {});
    const loop = (t: number) => {
      this.raf = requestAnimationFrame(loop);
      this.tick(t);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.lastT = null;
    this.unsub?.();
    this.unsub = null;
    this.detachInput?.();
    this.detachInput = null;
    this.scheduler.stop();
    this.destroyGpu();
  }

  private destroyGpu(): void {
    const g = this.gpu;
    if (!g) return;
    for (const b of [g.camBuf, g.gridBuf, g.lineBuf]) b.destroy();
    for (const p of this.o.passes ?? []) p.dispose();
    for (const t of [g.rgb, g.depth, g.mask, g.confidence, g.depthBuffer]) t?.destroy();
    g.context.unconfigure();
    this.gpu = null;
    this.hasRgb = false;
    this.hasDepth = false;
    this.hasConfidence = false;
    this.hasMask = false;
  }

  private ensureGpu(): Gpu | null {
    if (this.gpu) return this.gpu;
    const device = this.o.getDevice();
    if (!device) return null;
    const context = this.o.canvas.getContext('webgpu');
    if (!context) {
      this.state.error = 'no webgpu context';
      return null;
    }
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const ub = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    const camBuf = device.createBuffer({ size: CAMERA_UNIFORM_BYTES, usage: ub });
    const gridBuf = device.createBuffer({ size: 16, usage: ub });
    const lineBuf = device.createBuffer({
      size: MAX_LINE_VERTICES * LINE_VERTEX_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const depthStencil = (write: boolean): GPUDepthStencilState => ({
      format: 'depth24plus',
      depthWriteEnabled: write,
      depthCompare: 'less',
    });
    const mod = (code: string) => device.createShaderModule({ code });
    const bgMod = mod(BACKGROUND_WGSL);
    const bg = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: bgMod, entryPoint: 'vs' },
      fragment: { module: bgMod, entryPoint: 'fs', targets: [{ format }] },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
    });
    const lnMod = mod(LINES_WGSL);
    const lines = device.createRenderPipeline({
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
      fragment: { module: lnMod, entryPoint: 'fs', targets: [{ format, blend: BLEND }] },
      primitive: { topology: 'line-list' },
      depthStencil: depthStencil(false),
    });
    const ptMod = mod(POINTS_WGSL);
    const points = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: ptMod, entryPoint: 'vs' },
      fragment: { module: ptMod, entryPoint: 'fs', targets: [{ format, blend: BLEND }] },
      depthStencil: depthStencil(true),
    });
    const tex = (w: number, h: number, f: GPUTextureFormat, extra = 0) =>
      device.createTexture({
        size: [w, h],
        format: f,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | extra,
      });
    this.gpu = {
      device,
      context,
      format,
      camBuf,
      gridBuf,
      lineBuf,
      sampler,
      bg,
      lines,
      points,
      linesBind: device.createBindGroup({
        layout: lines.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: camBuf } }],
      }),
      rgb: tex(1, 1, 'rgba8unorm', GPUTextureUsage.RENDER_ATTACHMENT),
      depth: tex(1, 1, 'r32float'),
      mask: tex(1, 1, 'r8unorm'),
      confidence: tex(1, 1, 'r8uint'),
      depthBuffer: null,
      bgBind: null,
      pointsBind: null,
    };
    this.rebind();
    return this.gpu;
  }

  private rebind(): void {
    const g = this.gpu;
    if (!g) return;
    g.bgBind = g.device.createBindGroup({
      layout: g.bg.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: g.camBuf } },
        { binding: 1, resource: g.rgb.createView() },
        { binding: 2, resource: g.sampler },
      ],
    });
    g.pointsBind = g.device.createBindGroup({
      layout: g.points.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: g.camBuf } },
        { binding: 1, resource: g.depth.createView() },
        { binding: 2, resource: g.mask.createView() },
        { binding: 3, resource: { buffer: g.gridBuf } },
      ],
    });
  }

  private replaceTexture(
    key: 'rgb' | 'depth' | 'mask' | 'confidence',
    w: number,
    h: number,
    format: GPUTextureFormat,
    extra = 0,
  ): GPUTexture {
    const g = this.gpu!;
    const cur = g[key];
    if (cur.width === w && cur.height === h) return cur;
    cur.destroy();
    g[key] = g.device.createTexture({
      size: [w, h],
      format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | extra,
    });
    this.rebind();
    return g[key];
  }

  /** One capture frame: decode RGB, upload depth / mask, then publish the pose. */
  private async ingest(f: CapturedFrame): Promise<void> {
    if (!this.ensureGpu()) return;
    try {
      assertArkitConventions(f.meta.conventions);
    } catch (e) {
      this.state.error = String(e);
      return;
    }
    const rgb = section(f, 'rgb');
    let img = null;
    if (rgb) {
      try {
        img = await decodeJpeg(rgb.data, DEFAULT_DECODER);
      } catch (e) {
        console.warn('[stage3] rgb decode failed', e);
      }
    }
    const g = this.gpu; // may have been released while decoding
    if (!g) {
      img?.close();
      return;
    }
    if (img && isSaneSize(img.width, img.height)) {
      const t = this.replaceTexture(
        'rgb',
        img.width,
        img.height,
        'rgba8unorm',
        GPUTextureUsage.RENDER_ATTACHMENT,
      );
      g.device.queue.copyExternalImageToTexture(
        { source: img.source as GPUCopyExternalImageSource },
        { texture: t },
        [img.width, img.height],
      );
      this.hasRgb = true;
    }
    img?.close();
    const depth = section(f, 'depth');
    if (
      depth?.format === 'f32' &&
      isSaneSection(depth.width, depth.height, depth.data.byteLength, 4)
    ) {
      const t = this.replaceTexture('depth', depth.width, depth.height, 'r32float');
      const data = sectionAsFloat32(depth);
      g.device.queue.writeTexture(
        { texture: t },
        data as Float32Array<ArrayBuffer>,
        { bytesPerRow: depth.width * 4 },
        [depth.width, depth.height],
      );
      this.hasDepth = true;
    }
    const mask = section(f, 'personMask');
    if (mask?.format === 'u8' && isSaneSection(mask.width, mask.height, mask.data.length, 1)) {
      const t = this.replaceTexture('mask', mask.width, mask.height, 'r8unorm');
      g.device.queue.writeTexture(
        { texture: t },
        mask.data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: mask.width },
        [mask.width, mask.height],
      );
      this.hasMask = true;
    }
    const conf = section(f, 'confidence');
    if (conf?.format === 'u8' && isSaneSection(conf.width, conf.height, conf.data.length, 1)) {
      const t = this.replaceTexture('confidence', conf.width, conf.height, 'r8uint');
      g.device.queue.writeTexture(
        { texture: t },
        conf.data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: conf.width },
        [conf.width, conf.height],
      );
      this.hasConfidence = true;
    }
    if (this.o.uvTransformFor) this.rig.uvTransform = this.o.uvTransformFor(f.meta);
    const now = performance.now();
    this.rig.pushCapture({
      time: f.meta.timestamps.arkit,
      localMs: now,
      cameraToWorld: f.meta.cameraToWorld,
      intrinsics: f.meta.intrinsics,
    });
    this.state.framesShown++;
    this.state.lastFrameId = f.meta.frameId;
  }

  private resize(g: Gpu): [number, number] {
    const c = this.o.canvas;
    const dpr = globalThis.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(c.clientWidth * dpr));
    const h = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== h || !g.depthBuffer) {
      c.width = w;
      c.height = h;
      g.depthBuffer?.destroy();
      g.depthBuffer = g.device.createTexture({
        size: [w, h],
        format: 'depth24plus',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    }
    return [w, h];
  }

  private tick(t: number): void {
    const g = this.ensureGpu();
    const dt = this.lastT === null ? 0 : Math.min(0.1, (t - this.lastT) / 1000);
    this.lastT = t;
    this.rig.update(dt);
    if (!g) return;
    const [w, h] = this.resize(g);
    const cam = this.rig.frame(performance.now(), w, h);
    this.state.firstPersonWeight = cam.firstPersonWeight;
    packCamera(cam, this.camData);
    g.device.queue.writeBuffer(g.camBuf, 0, this.camData);

    const lb = new LineBuilder();
    addGrid(lb);
    addAxes(lb);
    const cap = this.rig.captureIntrinsics();
    if (cam.hasCapture && cap)
      addFrustum(lb, cam.captureCameraToWorld, cap, 1 - cam.firstPersonWeight);
    const lineData = lb.toFloat32();
    const lineCount = Math.min(MAX_LINE_VERTICES, lb.vertexCount);
    g.device.queue.writeBuffer(g.lineBuf, 0, lineData, 0, lineCount * LINE_VERTEX_FLOATS);
    const gridU = new ArrayBuffer(16);
    new Uint32Array(gridU, 0, 2).set([GRID_COLS, GRID_ROWS]);
    new Float32Array(gridU, 8, 2).set([Math.max(1.5, 2 * (globalThis.devicePixelRatio || 1)), 1]);
    g.device.queue.writeBuffer(g.gridBuf, 0, gridU);

    const passes = this.o.passes ?? [];
    const capture: CaptureTextures | null =
      this.hasDepth && this.hasRgb && cam.hasCapture
        ? {
            rgb: g.rgb,
            depth: g.depth,
            confidence: this.hasConfidence ? g.confidence : null,
            mask: this.hasMask ? g.mask : null,
            frameId: this.state.lastFrameId ?? -1,
          }
        : null;
    for (const p of passes)
      p.prepare({ device: g.device, camera: g.camBuf, time: t / 1000, dt, capture });

    const enc = g.device.createCommandEncoder({ label: 'stage3' });
    const colorView = g.context.getCurrentTexture().createView();
    const depthView = g.depthBuffer!.createView();
    const pass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: colorView,
          clearValue: { r: 0.02, g: 0.02, b: 0.03, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: passes.length > 0 ? 'store' : 'discard',
      },
    });
    if (this.hasRgb && cam.hasCapture && g.bgBind) {
      pass.setPipeline(g.bg);
      pass.setBindGroup(0, g.bgBind);
      pass.draw(3);
    }
    pass.setPipeline(g.lines);
    pass.setBindGroup(0, g.linesBind);
    pass.setVertexBuffer(0, g.lineBuf);
    pass.draw(lineCount);
    const tp = this.o.showTestPattern ?? true;
    if ((typeof tp === 'function' ? tp() : tp) && this.hasDepth && cam.hasCapture && g.pointsBind) {
      pass.setPipeline(g.points);
      pass.setBindGroup(0, g.pointsBind);
      pass.draw(6, GRID_COLS * GRID_ROWS);
    }
    pass.end();
    const targets = {
      color: colorView,
      colorFormat: g.format,
      depth: depthView,
      depthFormat: 'depth24plus' as const,
      width: w,
      height: h,
    };
    for (const p of passes) p.encode(enc, targets);
    g.device.queue.submit([enc.finish()]);
    for (const p of passes) p.afterSubmit?.();
  }
}
