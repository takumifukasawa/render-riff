/**
 * Stage-3 check view (imperative, outside React): the current HOST of the stage-3 passes and a
 * client of the render host (host/render-host.ts, T403: the device and the one frame loop live
 * there). It owns the canvas context on the host device, the CameraRig + Camera uniform buffer,
 * the capture textures and the colour + depth32float targets, and runs the `PassRegistry`
 * (pipeline/pass.ts) every frame: clear -> prepare all -> encode all in slot order
 * (opaque -> background -> transparent -> overlay). Passes see only FrameContext / FrameTargets,
 * so the stage-4 render graph can host them unchanged.
 *
 * Registered here: `m2-cube` (opaque), `background` (background), `check-overlays` (overlay).
 * The T304 VFX lanes (vfx/vfx-layer.ts) register into the `transparent` slot via
 * `view.passes.add(...)` (stage3-runtime.ts).
 *
 * Capture frames: latest-only (LatestScheduler). After the RGB is decoded, depth / mask /
 * confidence are uploaded and the pose is pushed to the rig, so pose, RGB and depth of one frame
 * id go live together. `stop()` releases every GPU resource and the subscription.
 */
import {
  sectionAsFloat32,
  type DecodedSection,
  type FrameMeta,
  type InterfaceOrientation,
} from '@render-riff/frame-format';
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
import {
  OrientationResolver,
  nextOrientationMode,
  type OrientationMode,
  withResolvedOrientation,
  type OrientationSource,
} from '../camera/pose-orientation';
import type { UvAffine } from '../camera/projection';
import { CAMERA_UNIFORM_BYTES, packCamera } from '../camera/uniforms';
import {
  clearTargets,
  PassRegistry,
  type CaptureTextures,
  type FrameContext,
  type FrameTargets,
} from '../pipeline/pass';
import { clampTargetSize, shouldDropFrame } from './frame-guards';
import { attachInput, type Stage3Action } from './input';
import { OverlayPass } from './overlay-pass';
import type { HostFrame, RenderHost } from '../../host/render-host';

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
  /** Capture frames skipped because their RGB / depth was unusable (pairing guard). */
  droppedFrames: number;
  /** Display orientation of the last frame (null = unknown = sensor-native landscapeRight). */
  orientation: InterfaceOrientation | null;
  /** Where it came from: the camera pose (gravity, the truth) or the frame metadata (fallback). */
  orientationSource: OrientationSource | null;
  /** Orientation mode (T316): landscape / lock / auto4. */
  orientationMode: OrientationMode;
}

export interface Stage3ViewOptions {
  canvas: HTMLCanvasElement;
  source: CaptureSource | null;
  /** Device + frame loop owner; the view registers as a client while started. */
  host: RenderHost;
  /**
   * Free-camera / key input (stage3/view/input.ts `attachInput`) on the canvas. Default true.
   * False when input arrives as messages instead (host/engine-service.ts `stage3.input`).
   */
  domInput?: boolean;
  rig?: CameraRig;
  /**
   * Per-frame orientation: display (oriented image) uv -> sensor uv, row-major 2x3. Shaped for
   * T301's `orientationUvTransform(meta)` (apps/desktop/src/shared/orientation.ts); default identity.
   */
  uvTransformFor?: (meta: FrameMeta) => UvAffine;
  /**
   * Orientation source (T314): the camera pose decides, metadata is the fallback. `uvTransformFor`
   * receives the metadata with `orientation` replaced by the resolved value. Default: a new resolver.
   */
  orientation?: OrientationResolver;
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
  onUncaptured: (e: Event) => void;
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
  readonly passes = new PassRegistry({
    // One failing pass must not blank the view: surface it in the HUD line (state.error).
    onError: (e) => this.setError(`pass ${e.pass} ${e.phase} failed: ${e.message}`),
  });
  /** Background params (frontFill / backFill / minConfidence / depthMinWeight / debug), namespace `background`. */
  readonly background: BackgroundParamSet;
  private readonly cubePass = new CubePass();
  private gpu: Gpu | null = null;
  private started = false;
  private readonly client = { order: 0, frame: (f: HostFrame) => this.tick(f) };
  private frameIndex = 0;
  private detachInput: (() => void) | null = null;
  private unsub: (() => void) | null = null;
  private readonly scheduler: LatestScheduler<CapturedFrame>;
  private readonly camData = new Float32Array(CAMERA_UNIFORM_BYTES / 4);
  private hasRgb = false;
  private hasDepth = false;
  /** Frames skipped because their RGB / depth was unusable (see shouldDropFrame). */
  private droppedFrames = 0;
  private captureVersion = 0;
  private readonly lostDevices = new WeakSet<GPUDevice>();
  private lastUncaptured = 0;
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
    droppedFrames: 0,
    orientation: null,
    orientationSource: null,
    orientationMode: 'landscape',
  };
  private readonly orientation: OrientationResolver;

  constructor(private readonly o: Stage3ViewOptions) {
    this.rig = o.rig ?? new CameraRig();
    this.orientation = o.orientation ?? new OrientationResolver();
    this.background = createBackgroundParams(o.background);
    // Capture ingest is scheduled in the host loop (no rAF of its own).
    this.scheduler = new LatestScheduler<CapturedFrame>({
      process: (f) => this.ingest(f),
      requestFrame: (cb) => o.host.requestFrame(() => cb()),
      cancelFrame: (h) => o.host.cancelFrame(h),
    });
    this.passes.add(this.cubePass);
    this.passes.add(new BackgroundPass(this.background));
    this.passes.add(
      new OverlayPass({
        captureIntrinsics: () => this.rig.captureIntrinsics(),
        forcePoints: () => this.background.get('debug') === 'points',
      }),
    );
  }

  private setError(message: string | null): void {
    this.state.error = message;
  }

  getState(): Stage3ViewState {
    return {
      ...this.state,
      mode: this.rig.mode,
      cubePlaced: this.cubePass.model !== null,
      debug: this.background.get('debug'),
      droppedFrames: this.droppedFrames,
      orientationMode: this.orientation.mode,
    };
  }

  /** Called when the mode changes (so the `camera.orientationMode` param can follow the O key). */
  onOrientationMode: ((m: OrientationMode) => void) | null = null;

  get orientationMode(): OrientationMode {
    return this.orientation.mode;
  }

  set orientationMode(m: OrientationMode) {
    if (m === this.orientation.mode) return;
    this.orientation.mode = m;
    this.onOrientationMode?.(m);
  }

  cycleOrientationMode(): OrientationMode {
    this.orientationMode = nextOrientationMode(this.orientation.mode);
    return this.orientation.mode;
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

  /** The view-independent key actions (C / B / O), from the keys or from `stage3.input`. */
  act(a: Stage3Action): void {
    if (a === 'placeCube') this.placeCube();
    else if (a === 'cycleOrientation') this.cycleOrientationMode();
    else this.cycleDebug();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.scheduler.start();
    this.unsub = this.o.source?.onFrame((f) => this.scheduler.push(f)) ?? null;
    if (this.o.domInput !== false) {
      this.detachInput = attachInput(
        this.o.canvas,
        this.rig,
        () => {},
        (a) => this.act(a),
      );
    }
    this.o.host.addClient(this.client);
  }

  stop(): void {
    this.started = false;
    this.o.host.removeClient(this.client);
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
    g.device.removeEventListener('uncapturederror', g.onUncaptured);
    g.context.unconfigure();
    this.gpu = null;
    this.hasRgb = false;
    this.hasDepth = false;
  }

  private ensureGpu(): Gpu | null {
    if (this.gpu) return this.gpu;
    const device = this.o.host.device;
    if (!device || this.lostDevices.has(device)) return null;
    const context = this.o.canvas.getContext('webgpu');
    if (!context) {
      this.state.error = 'no webgpu context';
      return null;
    }
    // A lost device is a terminal state of this view (the Engine owns the device and does not
    // recreate it): show it in the HUD line and stop rendering; no retry / reload loop.
    void device.lost.then((info) => {
      this.lostDevices.add(device);
      this.setError(`GPU device lost (${info.reason}): ${info.message}`);
      if (this.gpu?.device === device) this.destroyGpu();
    });
    const onUncaptured = (e: Event) => {
      const err = (e as GPUUncapturedErrorEvent).error;
      const now = performance.now();
      if (now - this.lastUncaptured < 1000) return; // rate-limit: a broken pass fires every frame
      this.lastUncaptured = now;
      console.warn('[stage3] uncaptured GPU error', err);
      this.setError(`GPU error: ${err?.message ?? 'unknown'}`);
    };
    device.addEventListener('uncapturederror', onUncaptured);
    const { format } = this.o.host.configureCanvas(this.o.canvas);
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
      onUncaptured,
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

  /** Frames without a usable person mask: nobody (0). */
  private resetMask(): void {
    const t = this.replaceTexture('mask', 1, 1);
    this.gpu!.device.queue.writeTexture(
      { texture: t },
      new Uint8Array([0]),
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
    const depth = section(f, 'depth');
    const rgbOk = !!img && isSaneSize(img.width, img.height);
    const depthOk =
      depth?.format === 'f32' && isSaneSection(depth.width, depth.height, depth.data.byteLength, 4);
    if (shouldDropFrame({ hasRgb: this.hasRgb, hasDepth: this.hasDepth, rgbOk, depthOk })) {
      // Keep pose and textures paired: this frame would put its pose on the old depth / RGB.
      img?.close();
      this.droppedFrames++;
      return;
    }
    if (img && rgbOk) {
      const t = this.replaceTexture('rgb', img.width, img.height);
      g.device.queue.copyExternalImageToTexture(
        { source: img.source as GPUCopyExternalImageSource },
        { texture: t },
        [img.width, img.height],
      );
      this.hasRgb = true;
    }
    img?.close();
    if (depth && depthOk) {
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
      } else if (key === 'mask' && g.tex.mask.width !== 1) {
        this.resetMask(); // never pair an old person mask with this frame's pose
      }
    }
    const ro = this.orientation.resolve(f.meta, { source: f.source, receivedAt: f.receivedAt });
    this.state.orientation = ro.orientation;
    this.state.orientationSource = ro.source;
    if (this.o.uvTransformFor) {
      this.rig.uvTransform = this.o.uvTransformFor(withResolvedOrientation(f.meta, ro));
    }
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
    const [w, h] = clampTargetSize(
      Math.round(c.clientWidth * dpr),
      Math.round(c.clientHeight * dpr),
      g.device.limits?.maxTextureDimension2D,
    );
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

  /**
   * One host frame. Time-based work (camera rig, shader `time` = the page clock as before T403)
   * uses real time; the passes' `dt` is the SIMULATION dt (`steps * fixedDt` from the host's
   * TimeAccumulator, 0 on a frame without a step): VFX lanes and the field depend on it only.
   */
  private tick(f: HostFrame): void {
    const g = this.ensureGpu();
    this.rig.update(f.dt);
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
      time: f.timestamp / 1000,
      dt: f.simDt,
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
    try {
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
    } catch (e) {
      // e.g. finish() on an encoder a failed pass left half-recorded: skip the frame, keep looping
      this.setError(`frame failed: ${e instanceof Error ? e.message : String(e)}`);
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
