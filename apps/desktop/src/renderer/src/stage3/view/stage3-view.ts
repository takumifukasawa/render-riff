/**
 * Stage-3 check view (imperative, outside React): the `game` VIEW of the host's render graph and
 * a client of the render host (host/render-host.ts: device, frame loop and graph live there).
 * It owns the canvas context on the host device, the CameraRig + Camera uniform buffer and the
 * capture textures. T404: its stage-3 `Pass`es run unchanged on the graph (`stage3Pass`, view
 * `game` only; T406: a simulating pass runs its compute node once per frame with this view's
 * camera inputs, then its draw hook per view): `stage3-clear` -> compute nodes -> prepare all
 * -> encode all in queue order (opaque -> background -> transparent -> overlay) into the graph's
 * `scene` (rgba16float, scene-linear, T405) + `depth` (depth32float) at the RENDER resolution, then the host's
 * letterboxed `present` into the canvas. Per host frame this client updates the rig and the
 * Camera buffer (at the render size) and hands the graph the view's camera inputs.
 *
 * Registered here: `stage3-clear`, `m2-cube` (opaque), `background` (background),
 * `check-overlays` (overlay). The T304 VFX lanes (vfx/vfx-layer.ts) register into the
 * `transparent` queue via `view.passes.add(...)` (stage3-runtime.ts).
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
import {
  captureTextureView,
  createCaptureTexture,
  type CaptureKey,
} from '../../capture/capture-textures';
import { decodeJpeg, DEFAULT_DECODER } from '../../capture/view/jpeg';
import {
  LatestScheduler,
  createLatestScheduler,
  startLatestScheduler,
  pushLatestScheduler,
  stopLatestScheduler,
} from '../../capture/view/latest-scheduler';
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
import { clearPass, stage3Pass, type Stage3Inputs } from '@render-riff/render-graph/standard';
import { srgbColorToLinear } from '@render-riff/gpu-pass';
import type { CaptureTextures, Pass } from '../pipeline/pass';
import { clampTargetSize, shouldDropFrame } from './frame-guards';
import { attachInput, type Stage3Action } from './input';
import { OverlayPass } from './overlay-pass';
import {
  GRAPH_DEPTH,
  GRAPH_SCENE,
  type HostFrame,
  type HostView,
  type RenderHost,
} from '../../host/render-host';
import { letterbox, type Rect, type Size } from '../../host/render-resolution';
import {
  canvasTargetTexture,
  createCanvasTarget,
  releaseCanvasTarget,
  type CanvasTarget,
} from '../../host/canvas-target';
import { createSceneView, SCENE_VIEW, type SceneView, type SceneViewSettings } from './scene-view';
import { getParam, setParam } from '@render-riff/params';

/** The stage-3 view's graph view name (the game view, decision 0011 #4). */
export const GAME_VIEW = 'game';

/** The stage-3 clear colour (sRGB 0.02 / 0.02 / 0.03) in scene-linear. */
export const STAGE3_CLEAR_LINEAR = srgbColorToLinear({ r: 0.02, g: 0.02, b: 0.03, a: 1 });

export interface StagePassOptions {
  /**
   * Also draw in the scene view (T421). For passes whose draw (`encode` / its queue hook, e.g.
   * `drawTransparent`) only draws state: simulation is the graph compute node (`simulate`, once
   * per frame, game camera) and `prepare` runs in the game view only, so the scene view just
   * draws again with its camera. Default false: the game view only (compute-only nodes like the
   * field, prepare-only links).
   */
  scene?: boolean;
}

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
  /** Resolution scale of this view (x the host's render resolution). Default 1. */
  scale?: number;
}

interface Gpu {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  camBuf: GPUBuffer;
  tex: Record<CaptureKey, GPUTexture>;
  onUncaptured: (e: Event) => void;
}

function section(f: CapturedFrame, name: string): DecodedSection | undefined {
  return f.sections.find((s) => s.name === name);
}

export class Stage3View {
  readonly rig: CameraRig;
  /**
   * The view's stage-3 passes, each run on the host graph through `stage3Pass` in view `game`
   * only. Order = queue (slot), then registration (as the old PassRegistry). `add` returns a
   * remover; `stop()` removes (and destroys) them all.
   */
  readonly passes = {
    add: (p: Pass, o: StagePassOptions = {}): (() => void) => {
      this.passNames.add(p.name);
      const gp = stage3Pass<CameraFrame, unknown>(p, {
        color: GRAPH_SCENE,
        depth: GRAPH_DEPTH,
        views: o.scene ? [GAME_VIEW, SCENE_VIEW] : [GAME_VIEW],
        // compute nodes (lanes, field) simulate once per frame with the GAME camera
        frameInputs: () => this.inputs,
        inputs: (ctx) => ctx.view.camera as Stage3Inputs<CameraFrame>,
      });
      const prepare = gp.prepare;
      // once per frame, in the game view (the scene view encodes what it prepared)
      const remove = this.o.host.addPass(
        o.scene && prepare
          ? { ...gp, prepare: (ctx) => (ctx.view.name === GAME_VIEW ? prepare(ctx) : undefined) }
          : gp,
      );
      this.removers.push(remove);
      return () => {
        this.passNames.delete(p.name);
        remove();
      };
    },
  };
  private readonly passNames = new Set<string>();
  private readonly removers: (() => void)[] = [];
  private unPassErrors: (() => void) | null = null;
  /** Camera inputs of the current frame (null until the GPU side is ready). */
  private inputs: Stage3Inputs<CameraFrame> | null = null;
  /** Render size of the last frame (the render resolution x scale; not the canvas size). */
  private renderSize_: Size = { width: 1, height: 1 };
  /** Per-view resolution scale (decision 0011 #13; default 1). */
  readonly scale: number;
  private removeView: (() => void) | null = null;
  private readonly hostView: HostView = {
    name: GAME_VIEW,
    canvasSize: () => ({ width: this.o.canvas.width, height: this.o.canvas.height }),
    output: () => (this.gpu && this.inputs ? this.gpu.context.getCurrentTexture() : null),
    camera: () => this.inputs,
    monitor: () => (this.monitor ? canvasTargetTexture(this.monitor, this.o.host) : null),
    afterSubmit: () => this.afterSubmit(),
  };
  /** The game monitor window's canvas (T421): the game view is presented into it too. */
  private monitor: CanvasTarget | null = null;
  private scene_: SceneView | null = null;
  /** Background params (frontFill / backFill / minConfidence / depthMinWeight / debug), namespace `background`. */
  readonly background: BackgroundParamSet;
  private readonly cubePass = new CubePass();
  private gpu: Gpu | null = null;
  private started = false;
  private readonly client = { order: 0, frame: (f: HostFrame) => this.tick(f) };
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
    this.scale = o.scale ?? 1;
    // Capture ingest is scheduled in the host loop (no rAF of its own).
    this.scheduler = createLatestScheduler<CapturedFrame>({
      process: (f) => this.ingest(f),
      requestFrame: (cb) => o.host.requestFrame(() => cb()),
      cancelFrame: (h) => o.host.cancelFrame(h),
    });
    // The stage-3 host cleared colour (0.02, 0.02, 0.03) + depth (1) before the passes. That
    // colour is sRGB-authored: the linear scene gets its linear value (same pixel after encode).
    this.removers.push(
      o.host.addPass(
        clearPass({
          name: 'stage3-clear',
          color: GRAPH_SCENE,
          depth: GRAPH_DEPTH,
          views: [GAME_VIEW, SCENE_VIEW],
          clearColor: STAGE3_CLEAR_LINEAR,
        }),
      ),
    );
    this.passes.add(this.cubePass, { scene: true });
    this.passes.add(new BackgroundPass(this.background), { scene: true });
    this.passes.add(
      new OverlayPass({
        captureIntrinsics: () => this.rig.captureIntrinsics(),
        forcePoints: () => getParam(this.background, 'debug') === 'points',
      }),
      { scene: true },
    );
  }

  /** Present the game view into this canvas too (the game monitor window); null = stop. */
  setMonitorCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.monitor?.canvas === canvas) return;
    if (this.monitor) releaseCanvasTarget(this.monitor);
    this.monitor = canvas ? createCanvasTarget(canvas) : null;
  }

  /** The scene view (null = closed: not in the graph). */
  get scene(): SceneView | null {
    return this.scene_;
  }

  /**
   * Open the scene view into `canvas` (the scene monitor window), or close it (null). Its passes
   * are this view's `{ scene: true }` passes; it lives while this view is started.
   */
  setSceneCanvas(canvas: HTMLCanvasElement | null, settings?: Partial<SceneViewSettings>): void {
    if (!canvas || !this.started) {
      this.scene_?.dispose();
      this.scene_ = null;
      return;
    }
    this.scene_?.dispose();
    this.scene_ = createSceneView({
      host: this.o.host,
      canvas,
      game: () => this.inputs,
      capturePose: () => this.rig.capturePose(),
      settings,
    });
  }

  private setError(message: string | null): void {
    this.state.error = message;
  }

  getState(): Stage3ViewState {
    return {
      ...this.state,
      mode: this.rig.mode,
      cubePlaced: this.cubePass.model !== null,
      debug: getParam(this.background, 'debug'),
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
    setParam(this.background, 'debug', nextDebugMode(getParam(this.background, 'debug')));
    return getParam(this.background, 'debug');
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
    startLatestScheduler(this.scheduler);
    this.unsub = this.o.source?.onFrame((f) => pushLatestScheduler(this.scheduler, f)) ?? null;
    if (this.o.domInput !== false) {
      this.detachInput = attachInput(
        this.o.canvas,
        this.rig,
        () => {},
        (a) => this.act(a),
      );
    }
    // One failing pass must not blank the view: surface it in the HUD line (state.error).
    this.unPassErrors = this.o.host.onPassError((e) => {
      if (this.passNames.has(e.pass))
        this.setError(`pass ${e.pass} ${e.phase} failed: ${e.message}`);
    });
    this.o.host.addClient(this.client);
    this.removeView = this.o.host.addView(this.hostView);
  }

  stop(): void {
    this.setSceneCanvas(null);
    this.setMonitorCanvas(null);
    this.started = false;
    this.o.host.removeClient(this.client);
    this.removeView?.();
    this.removeView = null;
    this.unPassErrors?.();
    this.unPassErrors = null;
    // removes (and destroys) the view's graph passes
    for (const r of this.removers.splice(0)) r();
    this.passNames.clear();
    this.unsub?.();
    this.unsub = null;
    this.detachInput?.();
    this.detachInput = null;
    stopLatestScheduler(this.scheduler);
    this.destroyGpu();
  }

  private destroyGpu(): void {
    this.inputs = null;
    const g = this.gpu;
    if (!g) return;
    g.camBuf.destroy();
    for (const t of Object.values(g.tex)) t.destroy();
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

  /** Canvas pixels follow the CSS size (a resize reconfigures only the canvas, not the targets). */
  private resizeCanvas(g: Gpu): Size {
    const c = this.o.canvas;
    const dpr = globalThis.devicePixelRatio || 1;
    const [w, h] = clampTargetSize(
      Math.round(c.clientWidth * dpr),
      Math.round(c.clientHeight * dpr),
      g.device.limits?.maxTextureDimension2D,
    );
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    return { width: w, height: h };
  }

  /** Render size of the last frame (render resolution x the view's scale). */
  renderSize(): Size {
    return { ...this.renderSize_ };
  }

  /** Where the render target lands in the canvas (letterboxed blit), canvas pixels. */
  canvasRect(): Rect {
    return letterbox(this.renderSize_, {
      width: this.o.canvas.width,
      height: this.o.canvas.height,
    });
  }

  /** After the host submitted the graph frame (the canvas holds this frame). */
  private afterSubmit(): void {
    const g = this.gpu;
    if (g && this.frameGpuWallMs) {
      const sink = this.frameGpuWallMs;
      const t0 = performance.now();
      void g.device.queue.onSubmittedWorkDone().then(() => {
        sink.push(performance.now() - t0);
        if (sink.length > 20_000) sink.splice(0, sink.length - 20_000);
      });
    }
    this.afterFrame?.();
  }

  /**
   * One host frame (before the graph frame): rig + Camera buffer at the RENDER size, the capture
   * texture views, then the inputs the graph hands to the passes (`ctx.view.camera`). Pass time
   * = the host clock (HostFrame.time, T404: one clock with the Engine); pass `dt` = the
   * SIMULATION dt (`steps * fixedDt`, 0 on a frame without a step): VFX lanes and the field
   * depend on it only. The rig's pose interpolation keeps the page clock (capture arrival times
   * are performance.now based).
   */
  private tick(f: HostFrame): void {
    const g = this.ensureGpu();
    this.rig.update(f.dt);
    if (!g) {
      this.inputs = null;
      return;
    }
    const canvas = this.resizeCanvas(g);
    const size = this.o.host.viewRenderSize(canvas, this.scale);
    this.renderSize_ = size;
    const cam = this.rig.frame(performance.now(), size.width, size.height);
    this.state.firstPersonWeight = cam.firstPersonWeight;
    this.lastCam = cam;
    packCamera(cam, this.camData);
    g.device.queue.writeBuffer(g.camBuf, 0, this.camData);
    if (this.o.cube?.autoPlace && !this.cubePass.model && cam.hasCapture) this.placeCube();

    const capture: CaptureTextures = {
      // rgb through its rgba8unorm-srgb view: passes sample linear values (T405)
      rgb: captureTextureView(g.tex.rgb, 'rgb'),
      depth: captureTextureView(g.tex.depth, 'depth'),
      mask: captureTextureView(g.tex.mask, 'mask'),
      confidence: captureTextureView(g.tex.confidence, 'confidence'),
      hasRgb: this.hasRgb,
      hasDepth: this.hasDepth,
      frameId: this.state.lastFrameId,
      version: this.captureVersion,
    };
    this.inputs = { cam, cameraBuffer: g.camBuf, capture };
  }
}
