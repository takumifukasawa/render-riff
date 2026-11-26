/**
 * Stage-3 check view (imperative, outside React): the current HOST of the stage-3 passes. It owns
 * the canvas on the Engine's GPU device, the frame loop, the CameraRig + Camera uniform buffer,
 * the capture textures and the colour + depth32float targets, and runs the `PassRegistry`
 * (pipeline/pass.ts) every frame: clear -> prepare all -> encode all in slot order
 * (opaque -> background -> transparent -> overlay). Passes see only FrameContext / FrameTargets,
 * so the stage-4 render graph can host them unchanged.
 *
 * Registered here: `m2-cube` (opaque), `background` (background), `check-overlays` (overlay).
 * The T304 VFX lanes (vfx/vfx-layer.ts) register into the `transparent` slot via
 * `view.passes.add(...)` (Stage3View.tsx).
 *
 * Capture frames: latest-only (LatestScheduler). After the RGB is decoded, depth / mask /
 * confidence are uploaded and the pose is pushed to the rig, so pose, RGB and depth of one frame
 * id go live together. `stop()` releases every GPU resource and the subscription.
 */
import { sectionAsFloat32, type DecodedSection, type FrameMeta } from '@render-riff/frame-format';
import type { CapturedFrame, CaptureSource } from '../../capture/capture-source';
import { decodeJpeg, DEFAULT_DECODER } from '../../capture/view/jpeg';
import { LatestScheduler } from '../../capture/view/latest-scheduler';
import { isSaneSection, isSaneSize } from '../../capture/view/limits';
import { BackgroundPass } from '../background/background-pass';
import { DEFAULT_CUBE_DISTANCE, DEFAULT_CUBE_SIZE, placeCubeInFront } from '../background/cube';
import { CubePass } from '../background/cube-pass';
import {
  createBackgroundParams,
  nextDebugMode,
  type BackgroundDebug,
  type BackgroundParams,
  type BackgroundParamSet,
} from '../background/params';
import type { Mat4 } from '../camera/mat4';
import { CameraRig, type CameraFrame, type CameraMode } from '../camera/camera-rig';
import { assertArkitConventions } from '../camera/conventions';
import type { UvAffine } from '../camera/projection';
import { CAMERA_UNIFORM_BYTES, packCamera } from '../camera/uniforms';
import {
  clearTargets,
  PassRegistry,
  type CaptureTextures,
  type FrameContext,
  type FrameTargets,
} from '../pipeline/pass';
import { attachInput } from './input';
import { OverlayPass } from './overlay-pass';

/** Depth target of the stage-3 view (the background writes frag_depth at full precision). */
export const DEPTH_FORMAT: GPUTextureFormat = 'depth32float';

export interface Stage3ViewState {
  mode: CameraMode;
  firstPersonWeight: number;
  framesShown: number;
  lastFrameId: number | null;
  error: string | null;
  cubePlaced: boolean;
  debug: BackgroundDebug;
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
  /** M2 cube placement: metres in front of the phone, edge length (defaults 1 m, 0.3 m). */
  cube?: { distance?: number; size?: number; autoPlace?: boolean };
  /** Initial background params (lanes + debug view). */
  background?: Partial<BackgroundParams>;
}

type CaptureKey = 'rgb' | 'depth' | 'mask' | 'confidence';

interface Gpu {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  camBuf: GPUBuffer;
  tex: Record<CaptureKey, GPUTexture>;
  depthTarget: GPUTexture | null;
}

function section(f: CapturedFrame, name: string): DecodedSection | undefined {
  return f.sections.find((s) => s.name === name);
}

const TEX_FORMAT: Record<CaptureKey, GPUTextureFormat> = {
  rgb: 'rgba8unorm',
  depth: 'r32float',
  mask: 'r8unorm',
  confidence: 'r8unorm',
};

export class Stage3View {
  readonly rig: CameraRig;
  /** Ordered pass list (slots: opaque, background, transparent, overlay). */
  readonly passes = new PassRegistry();
  /** Background params (frontFill / backFill / minConfidence / depthMinWeight / debug), namespace `background`. */
  readonly background: BackgroundParamSet;
  private readonly cubePass = new CubePass();
  private gpu: Gpu | null = null;
  private raf: number | null = null;
  private lastT: number | null = null;
  private frameIndex = 0;
  private detachInput: (() => void) | null = null;
  private unsub: (() => void) | null = null;
  private readonly scheduler: LatestScheduler<CapturedFrame>;
  private readonly camData = new Float32Array(CAMERA_UNIFORM_BYTES / 4);
  private hasRgb = false;
  private hasDepth = false;
  private captureVersion = 0;
  /** Camera of the last drawn frame (test hooks: projection of world points). */
  lastCam: CameraFrame | null = null;
  /**
   * Test hook (T311): runs in the frame task right after the submit (the canvas still holds the
   * frame just drawn, so drawImage / readback of it works). null = nothing, no cost.
   */
  afterFrame: (() => void) | null = null;
  /** Test hook: when set, the submit -> onSubmittedWorkDone wall time of every frame is pushed. */
  frameGpuWallMs: number[] | null = null;
  private state: Stage3ViewState = {
    mode: 'phone',
    firstPersonWeight: 0,
    framesShown: 0,
    lastFrameId: null,
    error: null,
    cubePlaced: false,
    debug: 'off',
  };

  constructor(private readonly o: Stage3ViewOptions) {
    this.rig = o.rig ?? new CameraRig();
    this.background = createBackgroundParams(o.background);
    this.scheduler = new LatestScheduler<CapturedFrame>({ process: (f) => this.ingest(f) });
    this.passes.add(this.cubePass);
    this.passes.add(new BackgroundPass(this.background));
    this.passes.add(
      new OverlayPass({
        captureIntrinsics: () => this.rig.captureIntrinsics(),
        forcePoints: () => this.background.get('debug') === 'points',
      }),
    );
  }

  getState(): Stage3ViewState {
    return {
      ...this.state,
      mode: this.rig.mode,
      cubePlaced: this.cubePass.model !== null,
      debug: this.background.get('debug'),
    };
  }

  /** Places (or re-places) the M2 cube in front of the latest phone pose; false without a capture. */
  placeCube(): boolean {
    const pose = this.rig.capturePose();
    if (!pose) return false;
    this.cubePass.model = placeCubeInFront(
      pose,
      this.o.cube?.distance ?? DEFAULT_CUBE_DISTANCE,
      this.o.cube?.size ?? DEFAULT_CUBE_SIZE,
    );
    return true;
  }

  /** World model matrix of the placed cube (column-major), null before placement. */
  cubeModel(): Mat4 | null {
    return this.cubePass.model;
  }

  /** Test hook: place the cube in front of an explicit camera pose (not the live rig pose). */
  placeCubeFromPose(cameraToWorld: Mat4, distance: number, size: number): void {
    this.cubePass.model = placeCubeInFront(cameraToWorld, distance, size);
  }

  cycleDebug(): BackgroundDebug {
    this.background.set('debug', nextDebugMode(this.background.get('debug')));
    return this.background.get('debug');
  }

  start(): void {
    if (this.raf !== null) return;
    this.scheduler.start();
    this.unsub = this.o.source?.onFrame((f) => this.scheduler.push(f)) ?? null;
    this.detachInput = attachInput(
      this.o.canvas,
      this.rig,
      () => {},
      (a) => {
        if (a === 'placeCube') this.placeCube();
        else this.cycleDebug();
      },
    );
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
    this.passes.destroy();
    const g = this.gpu;
    if (!g) return;
    g.camBuf.destroy();
    for (const t of Object.values(g.tex)) t.destroy();
    g.depthTarget?.destroy();
    g.context.unconfigure();
    this.gpu = null;
    this.hasRgb = false;
    this.hasDepth = false;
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
    const camBuf = device.createBuffer({
      size: CAMERA_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const tex = (k: CaptureKey) => createCaptureTexture(device, k, 1, 1);
    // 1x1 zero depth = missing everywhere (FAR) until the first depth section
    this.gpu = {
      device,
      context,
      format,
      camBuf,
      tex: {
        rgb: tex('rgb'),
        depth: tex('depth'),
        mask: tex('mask'),
        confidence: tex('confidence'),
      },
      depthTarget: null,
    };
    this.captureVersion++;
    this.resetConfidence();
    return this.gpu;
  }

  /** Frames without a confidence section: every sample counts as high confidence (2). */
  private resetConfidence(): void {
    const t = this.replaceTexture('confidence', 1, 1);
    this.gpu!.device.queue.writeTexture(
      { texture: t },
      new Uint8Array([2]),
      { bytesPerRow: 1 },
      [1, 1],
    );
  }

  private replaceTexture(key: CaptureKey, w: number, h: number): GPUTexture {
    const g = this.gpu!;
    const cur = g.tex[key];
    if (cur.width === w && cur.height === h) return cur;
    cur.destroy();
    g.tex[key] = createCaptureTexture(g.device, key, w, h);
    this.captureVersion++;
    return g.tex[key];
  }

  /** One capture frame: decode RGB, upload depth / mask / confidence, then publish the pose. */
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
      const t = this.replaceTexture('rgb', img.width, img.height);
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
      const t = this.replaceTexture('depth', depth.width, depth.height);
      g.device.queue.writeTexture(
        { texture: t },
        sectionAsFloat32(depth) as Float32Array<ArrayBuffer>,
        { bytesPerRow: depth.width * 4 },
        [depth.width, depth.height],
      );
      this.hasDepth = true;
    }
    for (const [name, key] of [
      ['personMask', 'mask'],
      ['confidence', 'confidence'],
    ] as const) {
      const s = section(f, name);
      if (s?.format === 'u8' && isSaneSection(s.width, s.height, s.data.length, 1)) {
        const t = this.replaceTexture(key, s.width, s.height);
        g.device.queue.writeTexture(
          { texture: t },
          s.data as Uint8Array<ArrayBuffer>,
          { bytesPerRow: s.width },
          [s.width, s.height],
        );
      } else if (key === 'confidence' && g.tex.confidence.width !== 1) {
        this.resetConfidence();
      }
    }
    if (this.o.uvTransformFor) this.rig.uvTransform = this.o.uvTransformFor(f.meta);
    this.rig.pushCapture({
      time: f.meta.timestamps.arkit,
      localMs: performance.now(),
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
    if (c.width !== w || c.height !== h || !g.depthTarget) {
      c.width = w;
      c.height = h;
      g.depthTarget?.destroy();
      g.depthTarget = g.device.createTexture({
        size: [w, h],
        format: DEPTH_FORMAT,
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
    this.lastCam = cam;
    packCamera(cam, this.camData);
    g.device.queue.writeBuffer(g.camBuf, 0, this.camData);
    if (this.o.cube?.autoPlace && !this.cubePass.model && cam.hasCapture) this.placeCube();

    const capture: CaptureTextures = {
      rgb: g.tex.rgb.createView(),
      depth: g.tex.depth.createView(),
      mask: g.tex.mask.createView(),
      confidence: g.tex.confidence.createView(),
      hasRgb: this.hasRgb,
      hasDepth: this.hasDepth,
      frameId: this.state.lastFrameId,
      version: this.captureVersion,
    };
    const ctx: FrameContext = {
      device: g.device,
      cam,
      cameraBuffer: g.camBuf,
      capture,
      colorFormat: g.format,
      depthFormat: DEPTH_FORMAT,
      time: t / 1000,
      dt,
      frameIndex: this.frameIndex++,
    };
    const targets: FrameTargets = {
      color: g.context.getCurrentTexture().createView(),
      colorFormat: g.format,
      depth: g.depthTarget!.createView(),
      depthFormat: DEPTH_FORMAT,
      width: w,
      height: h,
    };
    const enc = g.device.createCommandEncoder({ label: 'stage3' });
    clearTargets(enc, targets);
    this.passes.run(enc, targets, ctx);
    g.device.queue.submit([enc.finish()]);
    this.passes.afterSubmit();
    if (this.frameGpuWallMs) {
      const sink = this.frameGpuWallMs;
      const t0 = performance.now();
      void g.device.queue.onSubmittedWorkDone().then(() => {
        sink.push(performance.now() - t0);
        if (sink.length > 20_000) sink.splice(0, sink.length - 20_000);
      });
    }
    this.afterFrame?.();
  }
}

function createCaptureTexture(device: GPUDevice, key: CaptureKey, w: number, h: number) {
  return device.createTexture({
    size: [w, h],
    format: TEX_FORMAT[key],
    usage:
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_DST |
      (key === 'rgb' ? GPUTextureUsage.RENDER_ATTACHMENT : 0),
  });
}
