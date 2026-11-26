/**
 * CaptureDebugView: imperative controller behind the operator-layer debug panel. Subscribes to a
 * CaptureSource while shown, renders only the latest frame (LatestScheduler), and releases every
 * GPU resource + subscription when hidden. Rendering: RGB / overlay / confidence / mask on 2D
 * canvases, depth on the shared WebGPU device (depth-gpu.ts).
 */
import { sectionAsFloat32, type DecodedSection } from '@render-riff/frame-format';
import type { CaptureInputKind } from '../../../../shared/capture';
import {
  IDENTITY_UV,
  canvasTransform,
  orientationUvTransform,
  uprightSize,
  type Affine2x3,
} from '../../../../shared/orientation';
import type { CapturedFrame, CaptureSource } from '../capture-source';
import { confidenceToRgba, maskToRgba } from './confidence';
import { clampRange, DEFAULT_FAR_M, DEFAULT_NEAR_M } from './colormap';
import { DepthGpu } from './depth-gpu';
import { isSaneSection, isSaneSize } from './limits';
import {
  benchDecoders,
  decodeJpeg,
  syntheticJpeg,
  DEFAULT_DECODER,
  type DecoderKind,
} from './jpeg';
import { Ema, RateMeter, computeLatencyMs } from './latency';
import { LatestScheduler } from './latest-scheduler';
import { cameraAxes, projectAxis, translationOf } from './pose';

export interface Panels {
  rgb: HTMLCanvasElement;
  overlay: HTMLCanvasElement;
  depth: HTMLCanvasElement;
  confidence: HTMLCanvasElement;
  mask: HTMLCanvasElement;
  pose: HTMLCanvasElement;
}

export interface ViewStats {
  /** Which input produced the shown frame. */
  source: CaptureInputKind;
  frameId: number;
  sessionId: string | null;
  trackingState: string;
  trackingReason: string | null;
  intrinsics: { fx: number; fy: number; cx: number; cy: number; refW: number; refH: number };
  translation: [number, number, number];
  rgbSize: [number, number] | null;
  depthSize: [number, number] | null;
  fpsReceived: number;
  decodeMs: number | null;
  latencyMs: number | null;
  /** Frames replaced before they were drawn (renderer behind). */
  skippedLocal: number;
  drawn: number;
}

export interface DebugViewOptions {
  source: CaptureSource;
  panels: Panels;
  /** Shared Engine device (null while the engine has not initialised). */
  getDevice: () => GPUDevice | null;
  onStats: (s: ViewStats) => void;
  decoder?: DecoderKind;
  now?: () => number;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (h: number) => void;
  statsIntervalMs?: number;
}

function section(f: CapturedFrame, name: string): DecodedSection | undefined {
  return f.sections.find((s) => s.name === name);
}

/** Dev: VITE_CAPTURE_DECODER_BENCH=1 logs both JPEG decoders' mean ms once. */
const BENCH = import.meta.env['VITE_CAPTURE_DECODER_BENCH'] === '1';

export class CaptureDebugView {
  private benched = false;
  private near = DEFAULT_NEAR_M;
  private far = DEFAULT_FAR_M;
  private maskAlpha = 0.5;
  private active = false;
  private unsubs: (() => void)[] = [];
  private depthGpu: DepthGpu | null = null;
  private scheduler: LatestScheduler<CapturedFrame>;
  private readonly rate = new RateMeter(1000);
  private readonly decodeEma = new Ema(0.2);
  private latencyMs: number | null = null;
  private lastStatsAt = -Infinity;
  private lastDepth: { data: Float32Array; w: number; h: number } | null = null;
  private lastMask: Uint8Array | null = null;
  private maskSize: [number, number] = [0, 0];
  private readonly now: () => number;
  private readonly offscreenMask = document.createElement('canvas');
  private readonly scratch = document.createElement('canvas');
  /** Output (upright) UV -> sensor UV of the latest frame (frame meta orientation). */
  private uv: Affine2x3 = IDENTITY_UV;
  rgbSize: [number, number] | null = null;
  depthSize: [number, number] | null = null;
  /** Evidence for the hidden-state test: GPU submits by instances of this view, and live draws. */
  gpuSubmitsTotal = 0;

  constructor(private readonly o: DebugViewOptions) {
    this.now = o.now ?? (() => performance.now());
    this.scheduler = new LatestScheduler<CapturedFrame>({
      process: (f) => this.render(f),
      requestFrame: o.requestFrame,
      cancelFrame: o.cancelFrame,
    });
  }

  get isActive(): boolean {
    return this.active;
  }
  get skipped(): number {
    return this.scheduler.skipped;
  }
  get hasGpuResources(): boolean {
    return this.depthGpu !== null;
  }

  show(): void {
    if (this.active) return;
    this.active = true;
    this.scheduler.start();
    this.unsubs.push(
      this.o.source.onFrame((f) => {
        this.rate.tick(this.now());
        this.latencyMs = computeLatencyMs(f.receivedAt, f.meta.timestamps.sentAt, f.clockOffsetMs);
        this.scheduler.push(f);
      }),
    );
  }

  hide(): void {
    if (!this.active) return;
    this.active = false;
    for (const u of this.unsubs.splice(0)) u();
    this.scheduler.stop();
    if (this.depthGpu) {
      this.gpuSubmitsTotal += this.depthGpu.submits;
      this.depthGpu.destroy();
      this.depthGpu = null;
    }
  }

  dispose(): void {
    this.hide();
  }

  setRange(near: number, far: number): void {
    [this.near, this.far] = clampRange(near, far);
    this.redrawDepth();
  }

  setMaskAlpha(a: number): void {
    this.maskAlpha = Math.min(1, Math.max(0, a));
    void this.drawMaskPanels();
  }

  /** Total GPU submits so far (live instance + destroyed ones). */
  get gpuSubmits(): number {
    return this.gpuSubmitsTotal + (this.depthGpu?.submits ?? 0);
  }

  private ensureGpu(): DepthGpu | null {
    if (this.depthGpu) return this.depthGpu;
    const device = this.o.getDevice();
    if (!device) return null;
    try {
      this.depthGpu = new DepthGpu(device, this.o.panels.depth);
    } catch (e) {
      console.warn('[capture-view] depth GPU init failed', e);
      return null;
    }
    return this.depthGpu;
  }

  private redrawDepth(): void {
    if (!this.active || !this.lastDepth) return;
    const { data, w, h } = this.lastDepth;
    this.ensureGpu()?.draw(data, w, h, this.near, this.far, this.uv);
  }

  private async render(f: CapturedFrame): Promise<void> {
    if (!this.active) return;
    const { panels } = this.o;
    this.uv = orientationUvTransform(f.meta);

    const depth = section(f, 'depth');
    if (
      depth &&
      depth.format === 'f32' &&
      isSaneSection(depth.width, depth.height, depth.data.byteLength, 4)
    ) {
      const data = sectionAsFloat32(depth);
      this.lastDepth = { data, w: depth.width, h: depth.height };
      this.depthSize = [depth.width, depth.height];
      this.fit(panels.depth, ...uprightSize(this.uv, depth.width, depth.height));
      this.redrawDepth();
    }

    const conf = section(f, 'confidence');
    if (
      conf &&
      conf.format === 'u8' &&
      isSaneSection(conf.width, conf.height, conf.data.length, 1)
    ) {
      this.drawUpright(
        panels.confidence,
        this.rgbaCanvas(
          confidenceToRgba(conf.data, conf.width, conf.height),
          conf.width,
          conf.height,
        ),
        conf.width,
        conf.height,
      );
    }

    const mask = section(f, 'personMask');
    if (
      mask &&
      mask.format === 'u8' &&
      isSaneSection(mask.width, mask.height, mask.data.length, 1)
    ) {
      this.lastMask = mask.data;
      this.maskSize = [mask.width, mask.height];
    } else {
      this.lastMask = null;
    }

    const rgb = section(f, 'rgb');
    if (rgb) {
      if (BENCH && !this.benched) {
        this.benched = true;
        void benchDecoders(rgb.data.slice()).then((r) =>
          console.info(
            `[capture-view] decode ms/frame bitmap=${r.bitmap.toFixed(2)} imagedecoder=${r.imagedecoder.toFixed(2)} (${rgb.width}x${rgb.height}, ${rgb.length} B)`,
          ),
        );
        void syntheticJpeg().then(async (j) => {
          const r = await benchDecoders(j, 15);
          console.info(
            `[capture-view] decode ms/frame 1920x1440 (${j.length} B) bitmap=${r.bitmap.toFixed(2)} imagedecoder=${r.imagedecoder.toFixed(2)}`,
          );
        });
      }
      const t0 = this.now();
      let img;
      try {
        img = await decodeJpeg(rgb.data, this.o.decoder ?? DEFAULT_DECODER);
      } catch (e) {
        console.warn('[capture-view] rgb decode failed', e);
        return;
      }
      this.decodeEma.add(this.now() - t0);
      if (!this.active || !isSaneSize(img.width, img.height)) {
        img.close();
        return;
      }
      this.rgbSize = [img.width, img.height];
      this.drawUpright(panels.rgb, img.source, img.width, img.height);
      img.close();
    }
    await this.drawMaskPanels();
    this.drawPose(f);
    this.emitStats(f);
  }

  private async drawMaskPanels(): Promise<void> {
    const { panels } = this.o;
    if (!this.active) return;
    const m = this.lastMask;
    const [w, h] = this.maskSize;
    // Overlay = RGB copy + tinted mask (redrawn from scratch so alpha changes do not stack).
    const octx = panels.overlay.getContext('2d');
    if (octx && panels.rgb.width > 0) {
      // panels.rgb is already upright.
      this.fit(panels.overlay, panels.rgb.width, panels.rgb.height);
      octx.drawImage(panels.rgb, 0, 0);
    }
    if (!m || w === 0) {
      panels.mask.getContext('2d')?.clearRect(0, 0, panels.mask.width, panels.mask.height);
      return;
    }
    this.drawUpright(panels.mask, this.rgbaCanvas(maskToRgba(m, w, h, 1, true), w, h), w, h);
    const oc = this.offscreenMask;
    oc.width = w;
    oc.height = h;
    oc.getContext('2d')?.putImageData(
      new ImageData(maskToRgba(m, w, h, this.maskAlpha) as Uint8ClampedArray<ArrayBuffer>, w, h),
      0,
      0,
    );
    if (octx && panels.overlay.width > 0) {
      octx.imageSmoothingEnabled = true;
      octx.save();
      octx.setTransform(
        ...canvasTransform(this.uv, w, h, panels.overlay.width, panels.overlay.height),
      );
      octx.drawImage(oc, 0, 0);
      octx.restore();
    }
  }

  private drawPose(f: CapturedFrame): void {
    const c = this.o.panels.pose;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const size = Math.min(c.width, c.height) * 0.38;
    ctx.clearRect(0, 0, c.width, c.height);
    const ox = c.width / 2;
    const oy = c.height / 2;
    const axes = cameraAxes(f.meta.cameraToWorld);
    const items: [string, [number, number, number], string][] = [
      ['right', axes.right, '#f55'],
      ['up', axes.up, '#5f5'],
      ['fwd', axes.forward, '#59f'],
    ];
    ctx.font = '10px monospace';
    ctx.lineWidth = 2;
    for (const [name, v, color] of items) {
      const [x, y] = projectAxis(v, size);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + x, oy + y);
      ctx.stroke();
      ctx.fillText(name, ox + x + 2, oy + y);
    }
  }

  private emitStats(f: CapturedFrame): void {
    const t = this.now();
    if (t - this.lastStatsAt < (this.o.statsIntervalMs ?? 250)) return;
    this.lastStatsAt = t;
    const i = f.meta.intrinsics;
    const sid = (f.meta as unknown as { sessionId?: unknown }).sessionId;
    this.o.onStats({
      source: f.source,
      frameId: f.meta.frameId,
      sessionId: typeof sid === 'string' ? sid : null,
      trackingState: f.meta.trackingState,
      trackingReason: f.meta.trackingReason ?? null,
      intrinsics: {
        fx: i.fx,
        fy: i.fy,
        cx: i.cx,
        cy: i.cy,
        refW: i.referenceWidth,
        refH: i.referenceHeight,
      },
      translation: translationOf(f.meta.cameraToWorld),
      rgbSize: this.rgbSize,
      depthSize: this.depthSize,
      fpsReceived: this.rate.rate(t),
      decodeMs: this.decodeEma.value,
      latencyMs: this.latencyMs,
      skippedLocal: this.scheduler.skipped,
      drawn: this.scheduler.processed + 1,
    });
  }

  private fit(c: HTMLCanvasElement, w: number, h: number): void {
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
  }

  /** Sensor-orientation RGBA -> a scratch canvas (reused; consumed by the next `drawUpright`). */
  private rgbaCanvas(rgba: Uint8ClampedArray, w: number, h: number): HTMLCanvasElement {
    this.fit(this.scratch, w, h);
    this.scratch
      .getContext('2d')
      ?.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
    return this.scratch;
  }

  /** Draws a sensor-orientation image (srcW x srcH) upright into `c` (sized to the upright size). */
  private drawUpright(c: HTMLCanvasElement, src: CanvasImageSource, srcW: number, srcH: number) {
    const [dw, dh] = uprightSize(this.uv, srcW, srcH);
    this.fit(c, dw, dh);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(...canvasTransform(this.uv, srcW, srcH, dw, dh));
    ctx.drawImage(src, 0, 0);
    ctx.restore();
  }
}
