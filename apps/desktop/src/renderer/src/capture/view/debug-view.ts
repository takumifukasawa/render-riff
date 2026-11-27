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
import { type DepthGpu, createDepthGpu, destroyDepthGpu, drawDepthGpu } from './depth-gpu';
import { isSaneSection, isSaneSize } from './limits';
import {
  benchDecoders,
  decodeJpeg,
  syntheticJpeg,
  DEFAULT_DECODER,
  type DecoderKind,
} from './jpeg';
import {
  Ema,
  RateMeter,
  computeLatencyMs,
  createRateMeter,
  tickRateMeter,
  rateRateMeter,
  createEma,
  addEma,
} from './latency';
import {
  LatestScheduler,
  createLatestScheduler,
  startLatestScheduler,
  pushLatestScheduler,
  stopLatestScheduler,
} from './latest-scheduler';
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
  /** The render host's device (null before it was acquired). */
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
export type CaptureDebugView = {
  benched: boolean;
  near: number;
  far: number;
  maskAlpha: number;
  active: boolean;
  unsubs: (() => void)[];
  depthGpu: DepthGpu | null;
  scheduler: LatestScheduler<CapturedFrame>;
  readonly rate: RateMeter;
  readonly decodeEma: Ema;
  latencyMs: number | null;
  lastStatsAt: number;
  lastDepth: { data: Float32Array; w: number; h: number } | null;
  lastMask: Uint8Array | null;
  maskSize: [number, number];
  readonly now: () => number;
  readonly offscreenMask: HTMLCanvasElement;
  readonly scratch: HTMLCanvasElement;
  /** Output (upright) UV -> sensor UV of the latest frame (frame meta orientation). */
  uv: Affine2x3;
  rgbSize: [number, number] | null;
  depthSize: [number, number] | null;
  /** Evidence for the hidden-state test: GPU submits by instances of this view, and live draws. */
  gpuSubmitsTotal: number;
  readonly o: DebugViewOptions;
};

export function createCaptureDebugView(o: DebugViewOptions): CaptureDebugView {
  const self: CaptureDebugView = {
    benched: false,
    near: DEFAULT_NEAR_M,
    far: DEFAULT_FAR_M,
    maskAlpha: 0.5,
    active: false,
    unsubs: [],
    depthGpu: null,
    scheduler: createLatestScheduler<CapturedFrame>({
      process: (f) => renderCaptureDebugView(self, f),
      requestFrame: o.requestFrame,
      cancelFrame: o.cancelFrame,
    }),
    rate: createRateMeter(1000),
    decodeEma: createEma(0.2),
    latencyMs: null,
    lastStatsAt: -Infinity,
    lastDepth: null,
    lastMask: null,
    maskSize: [0, 0],
    now: o.now ?? (() => performance.now()),
    offscreenMask: document.createElement('canvas'),
    scratch: document.createElement('canvas'),
    uv: IDENTITY_UV,
    rgbSize: null,
    depthSize: null,
    gpuSubmitsTotal: 0,
    o,
  };
  return self;
}

export function isActiveCaptureDebugView(self: CaptureDebugView): boolean {
  return self.active;
}

export function skippedCaptureDebugView(self: CaptureDebugView): number {
  return self.scheduler.skipped;
}

export function hasGpuResourcesCaptureDebugView(self: CaptureDebugView): boolean {
  return self.depthGpu !== null;
}

export function showCaptureDebugView(self: CaptureDebugView): void {
  if (self.active) return;
  self.active = true;
  startLatestScheduler(self.scheduler);
  self.unsubs.push(
    self.o.source.onFrame((f) => {
      tickRateMeter(self.rate, self.now());
      self.latencyMs = computeLatencyMs(f.receivedAt, f.meta.timestamps.sentAt, f.clockOffsetMs);
      pushLatestScheduler(self.scheduler, f);
    }),
  );
}

export function hideCaptureDebugView(self: CaptureDebugView): void {
  if (!self.active) return;
  self.active = false;
  for (const u of self.unsubs.splice(0)) u();
  stopLatestScheduler(self.scheduler);
  if (self.depthGpu) {
    self.gpuSubmitsTotal += self.depthGpu.submits;
    destroyDepthGpu(self.depthGpu);
    self.depthGpu = null;
  }
}

export function disposeCaptureDebugView(self: CaptureDebugView): void {
  hideCaptureDebugView(self);
}

export function setRangeCaptureDebugView(self: CaptureDebugView, near: number, far: number): void {
  [self.near, self.far] = clampRange(near, far);
  redrawDepthCaptureDebugView(self);
}

export function setMaskAlphaCaptureDebugView(self: CaptureDebugView, a: number): void {
  self.maskAlpha = Math.min(1, Math.max(0, a));
  void drawMaskPanelsCaptureDebugView(self);
}

/** Total GPU submits so far (live instance + destroyed ones). */
export function gpuSubmitsCaptureDebugView(self: CaptureDebugView): number {
  return self.gpuSubmitsTotal + (self.depthGpu?.submits ?? 0);
}

function ensureGpuCaptureDebugView(self: CaptureDebugView): DepthGpu | null {
  if (self.depthGpu) return self.depthGpu;
  const device = self.o.getDevice();
  if (!device) return null;
  try {
    self.depthGpu = createDepthGpu(device, self.o.panels.depth);
  } catch (e) {
    console.warn('[capture-view] depth GPU init failed', e);
    return null;
  }
  return self.depthGpu;
}

function redrawDepthCaptureDebugView(self: CaptureDebugView): void {
  if (!self.active || !self.lastDepth) return;
  const { data, w, h } = self.lastDepth;
  const gpu = ensureGpuCaptureDebugView(self);
  if (gpu) drawDepthGpu(gpu, data, w, h, self.near, self.far, self.uv);
}

async function renderCaptureDebugView(self: CaptureDebugView, f: CapturedFrame): Promise<void> {
  if (!self.active) return;
  const { panels } = self.o;
  self.uv = orientationUvTransform(f.meta);

  const depth = section(f, 'depth');
  if (
    depth &&
    depth.format === 'f32' &&
    isSaneSection(depth.width, depth.height, depth.data.byteLength, 4)
  ) {
    const data = sectionAsFloat32(depth);
    self.lastDepth = { data, w: depth.width, h: depth.height };
    self.depthSize = [depth.width, depth.height];
    fitCaptureDebugView(self, panels.depth, ...uprightSize(self.uv, depth.width, depth.height));
    redrawDepthCaptureDebugView(self);
  }

  const conf = section(f, 'confidence');
  if (conf && conf.format === 'u8' && isSaneSection(conf.width, conf.height, conf.data.length, 1)) {
    drawUprightCaptureDebugView(
      self,
      panels.confidence,
      rgbaCanvasCaptureDebugView(
        self,
        confidenceToRgba(conf.data, conf.width, conf.height),
        conf.width,
        conf.height,
      ),
      conf.width,
      conf.height,
    );
  }

  const mask = section(f, 'personMask');
  if (mask && mask.format === 'u8' && isSaneSection(mask.width, mask.height, mask.data.length, 1)) {
    self.lastMask = mask.data;
    self.maskSize = [mask.width, mask.height];
  } else {
    self.lastMask = null;
  }

  const rgb = section(f, 'rgb');
  if (rgb) {
    if (BENCH && !self.benched) {
      self.benched = true;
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
    const t0 = self.now();
    let img;
    try {
      img = await decodeJpeg(rgb.data, self.o.decoder ?? DEFAULT_DECODER);
    } catch (e) {
      console.warn('[capture-view] rgb decode failed', e);
      return;
    }
    addEma(self.decodeEma, self.now() - t0);
    if (!self.active || !isSaneSize(img.width, img.height)) {
      img.close();
      return;
    }
    self.rgbSize = [img.width, img.height];
    drawUprightCaptureDebugView(self, panels.rgb, img.source, img.width, img.height);
    img.close();
  }
  await drawMaskPanelsCaptureDebugView(self);
  drawPoseCaptureDebugView(self, f);
  emitStatsCaptureDebugView(self, f);
}

async function drawMaskPanelsCaptureDebugView(self: CaptureDebugView): Promise<void> {
  const { panels } = self.o;
  if (!self.active) return;
  const m = self.lastMask;
  const [w, h] = self.maskSize;
  // Overlay = RGB copy + tinted mask (redrawn from scratch so alpha changes do not stack).
  const octx = panels.overlay.getContext('2d');
  if (octx && panels.rgb.width > 0) {
    // panels.rgb is already upright.
    fitCaptureDebugView(self, panels.overlay, panels.rgb.width, panels.rgb.height);
    octx.drawImage(panels.rgb, 0, 0);
  }
  if (!m || w === 0) {
    panels.mask.getContext('2d')?.clearRect(0, 0, panels.mask.width, panels.mask.height);
    return;
  }
  drawUprightCaptureDebugView(
    self,
    panels.mask,
    rgbaCanvasCaptureDebugView(self, maskToRgba(m, w, h, 1, true), w, h),
    w,
    h,
  );
  const oc = self.offscreenMask;
  oc.width = w;
  oc.height = h;
  oc.getContext('2d')?.putImageData(
    new ImageData(maskToRgba(m, w, h, self.maskAlpha) as Uint8ClampedArray<ArrayBuffer>, w, h),
    0,
    0,
  );
  if (octx && panels.overlay.width > 0) {
    octx.imageSmoothingEnabled = true;
    octx.save();
    octx.setTransform(
      ...canvasTransform(self.uv, w, h, panels.overlay.width, panels.overlay.height),
    );
    octx.drawImage(oc, 0, 0);
    octx.restore();
  }
}

function drawPoseCaptureDebugView(self: CaptureDebugView, f: CapturedFrame): void {
  const c = self.o.panels.pose;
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

function emitStatsCaptureDebugView(self: CaptureDebugView, f: CapturedFrame): void {
  const t = self.now();
  if (t - self.lastStatsAt < (self.o.statsIntervalMs ?? 250)) return;
  self.lastStatsAt = t;
  const i = f.meta.intrinsics;
  const sid = (f.meta as unknown as { sessionId?: unknown }).sessionId;
  self.o.onStats({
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
    rgbSize: self.rgbSize,
    depthSize: self.depthSize,
    fpsReceived: rateRateMeter(self.rate, t),
    decodeMs: self.decodeEma.value,
    latencyMs: self.latencyMs,
    skippedLocal: self.scheduler.skipped,
    drawn: self.scheduler.processed + 1,
  });
}

function fitCaptureDebugView(
  self: CaptureDebugView,
  c: HTMLCanvasElement,
  w: number,
  h: number,
): void {
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
}

/** Sensor-orientation RGBA -> a scratch canvas (reused; consumed by the next `drawUpright`). */
function rgbaCanvasCaptureDebugView(
  self: CaptureDebugView,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): HTMLCanvasElement {
  fitCaptureDebugView(self, self.scratch, w, h);
  self.scratch
    .getContext('2d')
    ?.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
  return self.scratch;
}

/** Draws a sensor-orientation image (srcW x srcH) upright into `c` (sized to the upright size). */
function drawUprightCaptureDebugView(
  self: CaptureDebugView,
  c: HTMLCanvasElement,
  src: CanvasImageSource,
  srcW: number,
  srcH: number,
) {
  const [dw, dh] = uprightSize(self.uv, srcW, srcH);
  fitCaptureDebugView(self, c, dw, dh);
  const ctx = c.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.setTransform(...canvasTransform(self.uv, srcW, srcH, dw, dh));
  ctx.drawImage(src, 0, 0);
  ctx.restore();
}
