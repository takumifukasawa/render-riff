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
 * Registered here: `stage3-clear`, `gbuffer-clear`, `m2-cube`, `scene-meshes` (SC02: the scene's
 * mesh entities; T414: G-buffer writer) (opaque), `background`
 * (background; T414: writes the unlit id), `lighting` (T414: full-screen deferred lighting from
 * the scene's `light` entities, queue `lighting`), `check-overlays` (overlay). The opaque and
 * background passes get the view's G-buffer (`stage3Pass` `gbuffer`). T415: `shadow-map` (queue
 * `shadow`, game view): the directional shadow provider draws every registered pass's
 * `drawShadow` hook (scene meshes, lit VFX lanes) into its map with the light's camera; the
 * lighting pass reads it (`shadow.*` params). SC02: the scene's `grid` /
 * `captureSource` entities switch the grid lines and the capture background + gizmo. The T304 VFX lanes (vfx/vfx-layer.ts) register into the
 * `transparent` queue via `view.passes.add(...)` (stage3-runtime.ts).
 *
 * Capture frames: latest-only (LatestScheduler). After the RGB is decoded, depth / mask /
 * confidence are uploaded and the pose is pushed to the rig, so pose, RGB and depth of one frame
 * id go live together. `stop()` releases every GPU resource and the subscription.
 */
import type { EffectiveValues } from '../../host/effective-values';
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
import { createBackgroundPass } from '../background/background-pass';
import { DEFAULT_CUBE_DISTANCE, DEFAULT_CUBE_SIZE, placeCubeInFront } from '../background/cube';
import { CubePass, createCubePass } from '../background/cube-pass';
import {
  createBackgroundParams,
  nextDebugMode,
  type BackgroundDebug,
  type BackgroundParams,
  type BackgroundParamSet,
} from '../background/params';
import type { Mat4 } from '../camera/mat4';
import {
  CameraRig,
  type CameraFrame,
  type CameraMode,
  createCameraRig,
  captureIntrinsicsCameraRig,
  capturePoseCameraRig,
  captureViewCameraRig,
  pushCaptureCameraRig,
  frameCameraRig,
} from '../camera/camera-rig';
import {
  applyOrbitInput,
  createSceneCameras,
  liveName,
  syncSceneCameras,
  updateSceneCameras,
  type SceneCameras,
} from '../camera/scene-cameras';
import { appSceneRegistry } from '../../scene/app-registry';
import { assertArkitConventions } from '../camera/conventions';
import {
  OrientationResolver,
  nextOrientationMode,
  type OrientationMode,
  withResolvedOrientation,
  type OrientationSource,
  createOrientationResolver,
  modeOrientationResolver,
  setModeOrientationResolver,
  resolveOrientationResolver,
} from '../camera/pose-orientation';
import type { UvAffine } from '../camera/projection';
import { CAMERA_UNIFORM_BYTES, packCamera } from '../camera/uniforms';
import {
  createSdfPass,
  drawDepthSdfPass,
  drawShadowSdfPass,
  sdfObjectsBounds,
  DEFAULT_SDF,
  type SdfPass,
  type SdfSettings,
  clearPass,
  createDirectionalShadow,
  createLightingPass,
  DEFAULT_LIGHTING,
  DEFAULT_SHADOW,
  gbufferClearPass,
  stage3Pass,
  type DirectionalShadow,
  type LightingSettings,
  type ShadowCasterBounds,
  type ShadowCasterTarget,
  type ShadowSettings,
  type Stage3Inputs,
} from '@render-riff/render-graph/standard';
import { graphErrors, type PassContext } from '@render-riff/render-graph';
import { srgbColorToLinear, timelineFieldsOf } from '@render-riff/gpu-pass';
import type { CaptureTextures, Pass } from '../pipeline/pass';
import { clampTargetSize, shouldDropFrame } from './frame-guards';
import { attachInput, type Stage3Action } from './input';
import type { FramePatch, Stage3Input } from '../../host/protocol';
import type { SceneFrameCameraView } from '../../host/scene-tab-stream';
import { createHelperPass } from './helper-pass';
import { selectionOutlineShapes } from './selection-outline';
import { createModePass } from './mode-pass';
import { createOverlayPass } from './overlay-pass';
import { createViewErrors, viewErrorLine, type ViewErrors } from './view-errors';
import {
  GRAPH_DEPTH,
  GRAPH_SCENE,
  GRAPH_SCENE_FORMAT,
  type HostFrame,
  type HostView,
  type RenderHost,
  addPassRenderHost,
  graphRenderHost,
  onDeviceLostRenderHost,
  addClientRenderHost,
  addViewRenderHost,
  removeClientRenderHost,
  deviceRenderHost,
  configureCanvasRenderHost,
  dynResScaleRenderHost,
  viewRenderSizeRenderHost,
} from '../../host/render-host';
import { letterbox, type Rect, type Size } from '../../host/render-resolution';
import {
  canvasTargetTexture,
  createCanvasTarget,
  releaseCanvasTarget,
  type CanvasTarget,
} from '../../host/canvas-target';
import {
  createSceneCamera,
  createSceneView,
  SCENE_VIEW,
  type SceneCamera,
  type SceneSurfaces,
  type SceneView,
  type SceneViewSettings,
} from './scene-view';
import {
  activeCameraFrame,
  createGameTabView,
  GAME_TAB_VIEW,
  type GameTabSurface,
  type GameTabView,
} from './game-tab-view';
import { gatePass } from '../pipeline/gate-pass';
import { createMeshPass, type MeshPass } from '../scene/mesh-pass';
import type { MeshMaterialSource } from '../scene/mesh-material-source';
import { meshInstanceBounds, syncMeshInstances } from '../scene/mesh-instances';
import { createShadowParams, shadowSettings, type ShadowParamSet } from '../scene/shadow-params';
import { createSdfParams, sdfSettings, type SdfParamSet } from '../scene/sdf-params';
import { materialTextureGroup, type MaterialTextureSet } from '../scene/material-textures';
import type { SdfPairSource } from '../scene/sdf-pair-source';
import { createSdfObjects, syncSdfObjects, type SdfObjects } from '../scene/sdf-objects';
import { createSceneLights, syncSceneLights, type SceneLights } from '../scene/scene-lights';
import {
  createLightingParams,
  lightingSettings,
  type LightingParamSet,
} from '../scene/lighting-params';
import {
  createSceneSystems,
  syncSceneSystems,
  type SceneSystems,
  type SceneSystemsSource,
} from '../scene/scene-systems';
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
  /** C401: `phone` while the camera blended to composites with the real image, else `free`. */
  mode: CameraMode;
  /** C401: the real-image background weight (the composited views' blend weight). */
  firstPersonWeight: number;
  /** C401: the Main Camera's effective live camera (id / name; null = its own view). */
  live: string | null;
  liveName: string | null;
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
   * Game camera / key input (stage3/view/input.ts `attachInput`) on the canvas. Default true.
   * False when input arrives as messages instead (host/engine-service.ts `stage3.input`).
   */
  domInput?: boolean;
  /** C401: a `{ param }` value the cameras read (Orbit yaw / pitch / distance); absent = none. */
  setParam?: (id: string, value: number) => boolean;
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
  /**
   * SC02: the scene this window renders (the engine service's scene mirror): its `mesh` entities
   * are drawn (`scene-meshes`) and its entities switch the grid / capture source / free particles
   * (scene/scene-systems.ts). Absent = no meshes, every system on.
   */
  scene?: () => SceneSystemsSource | null;
  /** RF02: editor `scene.input` messages handled so far (the Scene view tab frames carry it). */
  sceneInputs?: () => number;
  /**
   * SA04b: the scripts' override patch the scene was rendered with (the Scene view tab frames
   * carry it; null / absent = none).
   */
  sceneOverrides?: () => FramePatch | null;
  /** TBR2 (0031 D16): the selection's effective values (the Scene view tab frames carry them). */
  sceneEffective?: () => EffectiveValues | null;
  /** M2b: the project's material files (absent = the built-in material for every mesh). */
  materials?: MeshMaterialSource | undefined;
  /** T414: a light intensity given as `{ param }` (absent / undefined = 1). */
  resolveParam?: (id: string) => number | undefined;
  /** T416: the applied `map(p)` pipeline of an SDF map file (null = not compiled: not drawn). */
  sdfPipeline?: (file: string, device: GPUDevice) => GPURenderPipeline | null;
  /** M4S: the pipelines of the map files shaded by a material's GLSL (absent = none). */
  sdfPairs?: SdfPairSource | undefined;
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
export type Stage3View = {
  readonly rig: CameraRig;
  /** C401: the scene's cameras (Main Camera, live choice, blend, runtime poses). */
  readonly cameras: SceneCameras;
  /**
   * The view's stage-3 passes, each run on the host graph through `stage3Pass` in view `game`
   * only. Order = queue (slot), then registration (as the old PassRegistry). `add` returns a
   * remover; `stop()` removes (and destroys) them all.
   */
  readonly passes: { add: (p: Pass, o?: StagePassOptions) => () => void };
  readonly passNames: Set<string>;
  readonly removers: (() => void)[];
  unDeviceLost: (() => void) | null;
  /** What `state.error` is made of (view-errors.ts). */
  readonly errors: ViewErrors;
  /** Camera inputs of the current frame (null until the GPU side is ready). */
  inputs: Stage3Inputs<CameraFrame> | null;
  /**
   * T419c: what the Game view's passes draw with: `inputs` with the camera's output size = the
   * dynamic-resolution active size (the same object as `inputs` at full scale). `inputs` keeps the
   * full frame for the Scene view, the Game view tab and the shadow casters.
   */
  viewInputs: Stage3Inputs<CameraFrame> | null;
  /** Render size of the last frame (the render resolution x scale; not the canvas size). */
  renderSize_: Size;
  /** T419c: the active size of the last frame (= renderSize_ unless dynamic resolution scales). */
  activeSize_: Size;
  /** Per-view resolution scale (decision 0011 #13; default 1). */
  readonly scale: number;
  removeView: (() => void) | null;
  readonly hostView: HostView;
  /** The game monitor window's canvas (T421): the game view is presented into it too. */
  monitor: CanvasTarget | null;
  scene_: SceneView | null;
  /** GV01: the Game view tab's preview render (null = none: the tab copies the output canvas). */
  gameTab_: GameTabView | null;
  /** SC08: the scene camera, kept while the scene view closes and opens again (tab hide / show). */
  readonly sceneCamera: SceneCamera;
  /** Background params (frontFill / backFill / minConfidence / depthMinWeight / debug), namespace `background`. */
  readonly background: BackgroundParamSet;
  readonly cubePass: CubePass;
  /** SC02: the scene's mesh entities (one instanced draw, game + scene view). */
  readonly meshPass: MeshPass;
  /** SC02: which systems the scene turns on (synced once per host frame). */
  readonly systems: SceneSystems;
  /** T414: the scene's light entities as the lighting pass's light list (synced per frame). */
  readonly lights: SceneLights;
  /** T414: `lighting.*` params (enabled, direct, ambient). */
  readonly lighting: LightingParamSet;
  readonly lightingNow: LightingSettings;
  /** T415: `shadow.*` params and the directional shadow provider (map pass + receivers). */
  readonly shadowParams: ShadowParamSet;
  readonly shadowNow: ShadowSettings;
  readonly shadow: DirectionalShadow<unknown>;
  /** T416: the scene's SDF entities, the `sdf.*` params and the SDF pass (queue `sdf`). */
  readonly sdfObjects: SdfObjects;
  readonly sdfParams: SdfParamSet;
  readonly sdfNow: SdfSettings;
  readonly sdfPass: SdfPass<unknown>;
  /** T415: registered passes with a `drawShadow` hook (the shadow map's casters). */
  readonly shadowCasters: Set<Pass>;
  /** Casters whose `drawShadow` threw: skipped until removed (warned once). */
  readonly brokenCasters: WeakSet<Pass>;
  /**
   * T415: some caster has no CPU bounds this frame (lit GPU particles): the shadow fit keeps the
   * camera frustum. Set by the stage-3 runtime (the VFX layer); null = none.
   */
  unboundedCasters: (() => boolean) | null;
  gpu: Gpu | null;
  started: boolean;
  readonly client: { order: number; frame: (f: HostFrame) => void };
  detachInput: (() => void) | null;
  unsub: (() => void) | null;
  readonly scheduler: LatestScheduler<CapturedFrame>;
  readonly camData: Float32Array<ArrayBuffer>;
  hasRgb: boolean;
  hasDepth: boolean;
  /** Frames skipped because their RGB / depth was unusable (see shouldDropFrame). */
  droppedFrames: number;
  captureVersion: number;
  lastUncaptured: number;
  /** Camera of the last drawn frame (test hooks: projection of world points). */
  lastCam: CameraFrame | null;
  /**
   * Test hook (T311): runs in the frame task right after the submit (the canvas still holds the
   * frame just drawn, so drawImage / readback of it works). null = nothing, no cost.
   */
  afterFrame: (() => void) | null;
  /** Test hook: when set, the submit -> onSubmittedWorkDone wall time of every frame is pushed. */
  frameGpuWallMs: number[] | null;
  state: Omit<Stage3ViewState, 'error'>;
  readonly orientation: OrientationResolver;
  /** Called when the mode changes (so the `camera.orientationMode` param can follow the O key). */
  onOrientationMode: ((m: OrientationMode) => void) | null;
  readonly o: Stage3ViewOptions;
};

export function createStage3View(o: Stage3ViewOptions): Stage3View {
  const self: Stage3View = {
    rig: o.rig ?? createCameraRig(),
    cameras: createSceneCameras(),
    passes: {
      add: (p: Pass, o: StagePassOptions = {}): (() => void) => {
        self.passNames.add(p.name);
        if (p.drawShadow) self.shadowCasters.add(p);
        const gp = stage3Pass<CameraFrame, unknown>(p, {
          color: GRAPH_SCENE,
          depth: GRAPH_DEPTH,
          // T414: opaque / background writers fill the G-buffer (deferred lighting)
          gbuffer: p.slot === 'opaque' || p.slot === 'background',
          views: o.scene ? [GAME_VIEW, SCENE_VIEW, GAME_TAB_VIEW] : [GAME_VIEW],
          // compute nodes (lanes, field) simulate once per frame with the GAME camera
          frameInputs: () => self.inputs,
          inputs: (ctx) => ctx.view.camera as Stage3Inputs<CameraFrame>,
        });
        const prepare = gp.prepare;
        // once per frame, in the game view (the scene view encodes what it prepared)
        const remove = addPassRenderHost(
          self.o.host,
          o.scene && prepare
            ? { ...gp, prepare: (ctx) => (ctx.view.name === GAME_VIEW ? prepare(ctx) : undefined) }
            : gp,
        );
        self.removers.push(remove);
        return () => {
          self.passNames.delete(p.name);
          self.shadowCasters.delete(p);
          remove();
        };
      },
    },
    passNames: new Set<string>(),
    removers: [],
    unDeviceLost: null,
    errors: createViewErrors(),
    inputs: null,
    viewInputs: null,
    renderSize_: { width: 1, height: 1 },
    activeSize_: { width: 1, height: 1 },
    scale: o.scale ?? 1,
    removeView: null,
    hostView: {
      name: GAME_VIEW,
      dynamicResolution: true,
      canvasSize: () => ({ width: self.o.canvas.width, height: self.o.canvas.height }),
      output: () => (self.gpu && self.inputs ? self.gpu.context.getCurrentTexture() : null),
      camera: () => self.viewInputs,
      monitor: () => (self.monitor ? canvasTargetTexture(self.monitor, self.o.host) : null),
      afterSubmit: () => afterSubmitStage3View(self),
    },
    monitor: null,
    scene_: null,
    gameTab_: null,
    sceneCamera: createSceneCamera(),
    background: createBackgroundParams(o.background),
    cubePass: createCubePass(),
    meshPass: createMeshPass({
      scene: () => o.scene?.() ?? null,
      materials: o.materials,
      // panic bypass skips user code: the built-in material draws (decision 0011 #15)
      bypassUser: () => o.host.panic.mode() === 'bypass',
    }),
    systems: createSceneSystems(),
    lights: createSceneLights(),
    lighting: createLightingParams(),
    lightingNow: { ...DEFAULT_LIGHTING },
    shadowParams: createShadowParams(),
    shadowNow: { ...DEFAULT_SHADOW },
    shadow: createDirectionalShadow<unknown>({
      views: [GAME_VIEW],
      lights: () => self.lights.list,
      settings: () => shadowSettings(self.shadowParams, self.shadowNow),
      camera: () => {
        const c = self.inputs?.cam;
        return c ? { viewProj: c.viewProj, proj: c.proj, near: c.near } : null;
      },
      casters: () => shadowCasterBoundsStage3View(self),
      draw: (encoder, target, lightCamera, ctx) =>
        drawShadowCastersStage3View(self, encoder, target, lightCamera, ctx),
    }),
    sdfObjects: createSdfObjects(),
    sdfParams: createSdfParams(),
    sdfNow: { ...DEFAULT_SDF },
    sdfPass: createSdfPass<unknown>({
      views: [GAME_VIEW, SCENE_VIEW, GAME_TAB_VIEW],
      objects: () => {
        syncSdfObjects(self.sdfObjects, o.scene?.() ?? null, sdfMaterialsOf(o));
        return self.sdfObjects.list;
      },
      pipeline: (file, device) => o.sdfPipeline?.(file, device) ?? null,
      shaded: (file, shader, device) => o.sdfPairs?.pipeline(file, shader, device) ?? null,
      textureGroup: (images, device) =>
        materialTextureGroup(device, images as MaterialTextureSet | null),
      camera: (ctx) => (ctx.view.camera as Stage3Inputs<CameraFrame> | null)?.cameraBuffer ?? null,
      settings: () => sdfSettings(self.sdfParams, self.sdfNow),
      // panic bypass skips user code: no SDF object is drawn (decision 0011 #15)
      bypassUser: () => o.host.panic.mode() === 'bypass',
      // Frame.resolution = the Game view's active size (T419c; the render size at full scale)
      frameSize: () => self.activeSize_,
    }),
    shadowCasters: new Set<Pass>(),
    brokenCasters: new WeakSet<Pass>(),
    unboundedCasters: null,
    gpu: null,
    started: false,
    client: { order: 0, frame: (f: HostFrame) => tickStage3View(self, f) },
    detachInput: null,
    unsub: null,
    scheduler: createLatestScheduler<CapturedFrame>({
      process: (f) => ingestStage3View(self, f),
      requestFrame: (cb) => o.host.requestFrame(() => cb()),
      cancelFrame: (h) => o.host.cancelFrame(h),
    }),
    camData: new Float32Array(CAMERA_UNIFORM_BYTES / 4),
    hasRgb: false,
    hasDepth: false,
    droppedFrames: 0,
    captureVersion: 0,
    lastUncaptured: 0,
    lastCam: null,
    afterFrame: null,
    frameGpuWallMs: null,
    state: {
      mode: 'free',
      firstPersonWeight: 0,
      live: null,
      liveName: null,
      framesShown: 0,
      lastFrameId: null,
      cubePlaced: false,
      debug: 'off',
      droppedFrames: 0,
      orientation: null,
      orientationSource: null,
      orientationMode: 'landscape',
    },
    orientation: o.orientation ?? createOrientationResolver(),
    onOrientationMode: null,
    o,
  };
  self.removers.push(
    addPassRenderHost(
      o.host,
      clearPass({
        name: 'stage3-clear',
        color: GRAPH_SCENE,
        depth: GRAPH_DEPTH,
        views: [GAME_VIEW, SCENE_VIEW, GAME_TAB_VIEW],
        clearColor: STAGE3_CLEAR_LINEAR,
      }),
    ),
  );
  self.removers.push(
    addPassRenderHost(o.host, gbufferClearPass({ views: [GAME_VIEW, SCENE_VIEW, GAME_TAB_VIEW] })),
  );
  self.passes.add(self.cubePass, { scene: true });
  self.passes.add(self.meshPass, { scene: true });
  // the capture source entity (SC02) switches the background draw
  self.passes.add(
    gatePass(createBackgroundPass(self.background, { gbuffer: true }), () => self.systems.capture),
    { scene: true },
  );
  // T416: SDF objects (queue `sdf`, after the background: the real depth is in `depth`)
  self.removers.push(addPassRenderHost(o.host, self.sdfPass));
  // T415: the shadow map (queue `shadow`, game view), read by the lighting of both views
  for (const p of self.shadow.passes) self.removers.push(addPassRenderHost(o.host, p));
  self.removers.push(
    addPassRenderHost(
      o.host,
      createLightingPass({
        views: [GAME_VIEW, SCENE_VIEW, GAME_TAB_VIEW],
        camera: (ctx) =>
          (ctx.view.camera as Stage3Inputs<CameraFrame> | null)?.cameraBuffer ?? null,
        lights: () => self.lights.list,
        settings: (view) => {
          const s = lightingSettings(self.lighting, self.lightingNow);
          // V402: the Scene view's Shadows Show Flag (per-view params block)
          return view === SCENE_VIEW && self.scene_?.plan().shadows === false
            ? { ...s, shadows: false }
            : s;
        },
        shadow: self.shadow,
      }),
    ),
  );
  self.passes.add(
    createOverlayPass({
      forcePoints: () => getParam(self.background, 'debug') === 'points',
      grids: () => self.systems.grids,
      capture: () => self.systems.capture,
    }),
    { scene: true },
  );
  // V402: Unlit / Buffer Visualization / Wireframe, Scene view only (queue `hud`, before the helpers)
  self.removers.push(
    addPassRenderHost(
      o.host,
      createModePass({
        views: [SCENE_VIEW],
        mode: () => self.scene_?.plan().modeIndex ?? 0,
        wireSdf: () => self.scene_?.plan().wireSdf ?? false,
        meshes: () => ({
          inst: self.meshPass.inst,
          ranges: self.meshPass.instances.ranges,
          capacity: self.meshPass.capacity,
        }),
        sdf: () => self.sdfObjects.list,
      }),
    ),
  );
  // V401: editor-only helpers, Scene view only, after post (queue `hud`), never in the game view
  self.removers.push(
    addPassRenderHost(
      o.host,
      createHelperPass({
        views: [SCENE_VIEW],
        gizmos: () => self.scene_?.settings().gizmos ?? true,
        // C401: the capture frustum is the iPhone Camera's (drawn while one is enabled)
        capture: () => self.systems.capture && self.cameras.captureCamera,
        intrinsics: () => captureIntrinsicsCameraRig(self.rig),
        // SV02b / SV02c: the editor's helpers + icons for the camera this Scene view
        // frame is drawn with
        frame: (cam) => self.scene_?.helperFrame(cam) ?? { pxPerCss: 1, lines: [] },
        // SV02e: the selected meshes / SDF objects for the selection outline's mask
        outline: {
          shapes: (selected) =>
            selectionOutlineShapes(o.scene?.() ?? null, selected, self.sdfObjects.list),
          drawSdf: (rp, camera, device, frameIndex, pick) =>
            drawDepthSdfPass(self.sdfPass, rp, camera, device, frameIndex, pick),
        },
      }),
    ),
  );
  return self;
}

const sdfMaterialsOf = (o: Pick<Stage3ViewOptions, 'materials' | 'sdfPairs'>) => ({
  materials: o.materials,
  pairs: o.sdfPairs,
});

/**
 * T415: what the shadow casters cover: the scene meshes' world box (synced here, before the
 * mesh pass's own prepare, so the fit never lags a frame) + whether a GPU caster is unbounded.
 */
function shadowCasterBoundsStage3View(self: Stage3View): ShadowCasterBounds {
  const src = self.o.scene?.() ?? null;
  syncMeshInstances(self.meshPass.instances, src, self.o.materials);
  syncSdfObjects(self.sdfObjects, src, sdfMaterialsOf(self.o));
  const meshes = meshInstanceBounds(self.meshPass.instances);
  // T416: the SDF objects' proxy boxes cast too (only while they cast and are drawn)
  const s = sdfSettings(self.sdfParams, self.sdfNow);
  const sdf = s.enabled && s.castShadows ? sdfObjectsBounds(self.sdfObjects.list) : null;
  return {
    bounds:
      meshes && sdf
        ? {
            min: [0, 1, 2].map((k) => Math.min(meshes.min[k]!, sdf.min[k]!)) as [
              number,
              number,
              number,
            ],
            max: [0, 1, 2].map((k) => Math.max(meshes.max[k]!, sdf.max[k]!)) as [
              number,
              number,
              number,
            ],
          }
        : (meshes ?? sdf),
    unbounded: self.unboundedCasters?.() ?? false,
  };
}

/** T415: every registered caster's `drawShadow` with the light's camera (failures isolated). */
function drawShadowCastersStage3View(
  self: Stage3View,
  encoder: GPUCommandEncoder,
  target: ShadowCasterTarget,
  lightCamera: GPUBuffer,
  ctx: PassContext<unknown>,
): void {
  const i = self.inputs;
  if (!i) return;
  const fc = {
    device: ctx.device,
    cam: i.cam,
    cameraBuffer: lightCamera,
    capture: i.capture,
    colorFormat: GRAPH_SCENE_FORMAT,
    depthFormat: target.depthFormat,
    time: ctx.frame.time,
    dt: ctx.frame.dt,
    frameIndex: ctx.frame.frameIndex,
    ...timelineFieldsOf(ctx.frame),
  };
  for (const p of self.shadowCasters) {
    if (self.brokenCasters.has(p)) continue;
    try {
      p.drawShadow!(encoder, target, fc);
    } catch (e) {
      self.brokenCasters.add(p);
      console.warn(`[shadow] caster ${p.name} failed, skipped: ${(e as Error).message}`);
    }
  }
  // T416: the SDF objects packed this frame (the SDF pass's prepareFrame ran before any view)
  try {
    drawShadowSdfPass(self.sdfPass, encoder, target, lightCamera, ctx.device, ctx.frame.frameIndex);
  } catch (e) {
    console.warn(`[shadow] sdf objects failed: ${(e as Error).message}`);
  }
}

/** Present the game view into this canvas too (the game monitor window); null = stop. */
export function setMonitorCanvasStage3View(
  self: Stage3View,
  canvas: HTMLCanvasElement | null,
): void {
  if (self.monitor?.canvas === canvas) return;
  if (self.monitor) releaseCanvasTarget(self.monitor);
  self.monitor = canvas ? createCanvasTarget(canvas) : null;
}

/** The scene view (null = closed: not in the graph). */
export function sceneStage3View(self: Stage3View): SceneView | null {
  return self.scene_;
}

/**
 * Open the scene view into its surface (SC08: the editor tab's off-screen canvas), update it, or
 * close it (none). Its passes are this view's
 * `{ scene: true }` passes; it lives while this view is started. The camera survives a close.
 */
export function setSceneSurfacesStage3View(
  self: Stage3View,
  surfaces: SceneSurfaces,
  settings?: Partial<SceneViewSettings>,
): void {
  if (!surfaces.tab || !self.started) {
    self.scene_?.dispose();
    self.scene_ = null;
    return;
  }
  if (self.scene_) {
    self.scene_.setSurfaces(surfaces);
    return;
  }
  self.scene_ = createSceneView({
    host: self.o.host,
    surfaces,
    camera: self.sceneCamera,
    game: () => self.inputs,
    capturePose: () => capturePoseCameraRig(self.rig),
    settings,
    docSeq: () => self.o.scene?.()?.seq ?? null,
    inputSeq: () => self.o.sceneInputs?.() ?? null,
    overrides: () => self.o.sceneOverrides?.() ?? null,
    effective: () => self.o.sceneEffective?.() ?? null,
    cameras: () => {
      const out: SceneFrameCameraView[] = [...self.cameras.views].map(([id, v]) => ({
        id,
        c2w: Array.from(v.cameraToWorld),
        proj: Array.from(v.proj),
        live: id === self.cameras.live,
      }));
      // G402: the Main Camera = what the Game view rendered this frame (blended pose + lens)
      const main = self.cameras.camera;
      const cam = self.lastCam;
      if (main && cam)
        out.push({
          id: main.id,
          c2w: Array.from(cam.invView),
          proj: Array.from(cam.proj),
          live: false,
          main: true,
        });
      return out;
    },
  });
}

/**
 * GV01: render the Main Camera a second time into the Game view tab's surface (decision 0020
 * addendum: only while the tab is visible at a size of another aspect), or stop (null).
 */
export function setGameTabSurfaceStage3View(
  self: Stage3View,
  surface: GameTabSurface | null,
): void {
  if (!surface || !self.started) {
    self.gameTab_?.dispose();
    self.gameTab_ = null;
    return;
  }
  if (self.gameTab_) {
    self.gameTab_.setSurface(surface);
    return;
  }
  self.gameTab_ = createGameTabView({
    host: self.o.host,
    surface,
    game: () => self.inputs,
    fit: (w, h) => captureViewCameraRig(self.rig, performance.now(), w, h).fit,
  });
}

/** GV01: the Game view tab's preview render (null = none). */
export function gameTabStage3View(self: Stage3View): GameTabView | null {
  return self.gameTab_;
}

/** The HUD's error line now (one failing pass must not blank the view: it is said here). */
function errorLineStage3View(self: Stage3View): string | null {
  const g = graphRenderHost(self.o.host);
  const passes = g ? graphErrors(g).filter((e) => self.passNames.has(e.pass)) : [];
  return viewErrorLine(self.errors, passes, performance.now());
}

export function getStateStage3View(self: Stage3View): Stage3ViewState {
  return {
    ...self.state,
    error: errorLineStage3View(self),
    cubePlaced: self.cubePass.model !== null,
    debug: getParam(self.background, 'debug'),
    droppedFrames: self.droppedFrames,
    orientationMode: modeOrientationResolver(self.orientation),
  };
}

export function orientationModeStage3View(self: Stage3View): OrientationMode {
  return modeOrientationResolver(self.orientation);
}

export function setOrientationModeStage3View(self: Stage3View, m: OrientationMode): void {
  if (m === modeOrientationResolver(self.orientation)) return;
  setModeOrientationResolver(self.orientation, m);
  self.onOrientationMode?.(m);
}

export function cycleOrientationModeStage3View(self: Stage3View): OrientationMode {
  setOrientationModeStage3View(
    self,
    nextOrientationMode(modeOrientationResolver(self.orientation)),
  );
  return modeOrientationResolver(self.orientation);
}

/** Places (or re-places) the M2 cube in front of the latest phone pose; false without a capture. */
export function placeCubeStage3View(self: Stage3View): boolean {
  const pose = capturePoseCameraRig(self.rig);
  if (!pose) return false;
  self.cubePass.model = placeCubeInFront(
    pose,
    self.o.cube?.distance ?? DEFAULT_CUBE_DISTANCE,
    self.o.cube?.size ?? DEFAULT_CUBE_SIZE,
  );
  return true;
}

/** World model matrix of the placed cube (column-major), null before placement. */
export function cubeModelStage3View(self: Stage3View): Mat4 | null {
  return self.cubePass.model;
}

/** Test hook: place the cube in front of an explicit camera pose (not the live rig pose). */
export function placeCubeFromPoseStage3View(
  self: Stage3View,
  cameraToWorld: Mat4,
  distance: number,
  size: number,
): void {
  self.cubePass.model = placeCubeInFront(cameraToWorld, distance, size);
}

export function cycleDebugStage3View(self: Stage3View): BackgroundDebug {
  setParam(self.background, 'debug', nextDebugMode(getParam(self.background, 'debug')));
  return getParam(self.background, 'debug');
}

/**
 * C401: a Game view camera input (drag / wheel / keys): the live camera's Orbit params, through
 * the view's param reader / writer (`resolveParam` / `setParam` options).
 */
export function gameInputStage3View(self: Stage3View, i: Stage3Input): boolean {
  const set = self.o.setParam;
  if (!set) return false;
  return applyOrbitInput(self.cameras, i, (id) => self.o.resolveParam?.(id), set);
}

/** The view-independent key actions (C / B / O), from the keys or from `stage3.input`. */
export function actStage3View(self: Stage3View, a: Stage3Action): void {
  if (a === 'placeCube') placeCubeStage3View(self);
  else if (a === 'cycleOrientation') cycleOrientationModeStage3View(self);
  else cycleDebugStage3View(self);
}

export function startStage3View(self: Stage3View): void {
  if (self.started) return;
  self.started = true;
  startLatestScheduler(self.scheduler);
  self.unsub = self.o.source?.onFrame((f) => pushLatestScheduler(self.scheduler, f)) ?? null;
  if (self.o.domInput !== false) {
    self.detachInput = attachInput(
      self.o.canvas,
      { camera: (i) => gameInputStage3View(self, i), act: (a) => actStage3View(self, a) },
      () => self.cameras.mode,
    );
  }
  // the host's list, not a reaction on `device.lost`: that one would keep this view until the
  // device goes
  self.unDeviceLost = onDeviceLostRenderHost(self.o.host, (info) => {
    self.errors.device = `GPU device lost (${info.reason}): ${info.message}`;
    destroyGpuStage3View(self);
  });
  addClientRenderHost(self.o.host, self.client);
  self.removeView = addViewRenderHost(self.o.host, self.hostView);
}

export function stopStage3View(self: Stage3View): void {
  setSceneSurfacesStage3View(self, { tab: null });
  setGameTabSurfaceStage3View(self, null);
  setMonitorCanvasStage3View(self, null);
  self.started = false;
  removeClientRenderHost(self.o.host, self.client);
  self.removeView?.();
  self.removeView = null;
  self.unDeviceLost?.();
  self.unDeviceLost = null;
  // removes (and destroys) the view's graph passes
  for (const r of self.removers.splice(0)) r();
  self.passNames.clear();
  self.unsub?.();
  self.unsub = null;
  self.detachInput?.();
  self.detachInput = null;
  stopLatestScheduler(self.scheduler);
  destroyGpuStage3View(self);
}

function destroyGpuStage3View(self: Stage3View): void {
  self.inputs = null;
  self.viewInputs = null;
  const g = self.gpu;
  if (!g) return;
  g.camBuf.destroy();
  for (const t of Object.values(g.tex)) t.destroy();
  g.device.removeEventListener('uncapturederror', g.onUncaptured);
  g.context.unconfigure();
  self.gpu = null;
  self.hasRgb = false;
  self.hasDepth = false;
}

function ensureGpuStage3View(self: Stage3View): Gpu | null {
  const device = deviceRenderHost(self.o.host);
  if (self.gpu && self.gpu.device === device) return self.gpu;
  destroyGpuStage3View(self); // the host replaced the device
  if (!device) return null; // lost: the HUD line says so until the host has another one
  const context = self.o.canvas.getContext('webgpu');
  if (!context) {
    self.errors.context = 'no webgpu context';
    return null;
  }
  self.errors.context = null;
  self.errors.device = null;
  const onUncaptured = (e: Event) => {
    const err = (e as GPUUncapturedErrorEvent).error;
    const now = performance.now();
    if (now - self.lastUncaptured < 1000) return; // rate-limit: a broken pass fires every frame
    self.lastUncaptured = now;
    console.warn('[stage3] uncaptured GPU error', err);
    self.errors.gpu = { message: `GPU error: ${err?.message ?? 'unknown'}`, at: now };
  };
  device.addEventListener('uncapturederror', onUncaptured);
  const { format } = configureCanvasRenderHost(self.o.host, self.o.canvas);
  const camBuf = device.createBuffer({
    size: CAMERA_UNIFORM_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const tex = (k: CaptureKey) => createCaptureTexture(device, k, 1, 1);
  // 1x1 zero depth = missing everywhere (FAR) until the first depth section
  self.gpu = {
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
  self.captureVersion++;
  resetConfidenceStage3View(self);
  return self.gpu;
}

/** Frames without a confidence section: every sample counts as high confidence (2). */
function resetConfidenceStage3View(self: Stage3View): void {
  const t = replaceTextureStage3View(self, 'confidence', 1, 1);
  self.gpu!.device.queue.writeTexture(
    { texture: t },
    new Uint8Array([2]),
    { bytesPerRow: 1 },
    [1, 1],
  );
}

/** Frames without a usable person mask: nobody (0). */
function resetMaskStage3View(self: Stage3View): void {
  const t = replaceTextureStage3View(self, 'mask', 1, 1);
  self.gpu!.device.queue.writeTexture(
    { texture: t },
    new Uint8Array([0]),
    { bytesPerRow: 1 },
    [1, 1],
  );
}

function replaceTextureStage3View(
  self: Stage3View,
  key: CaptureKey,
  w: number,
  h: number,
): GPUTexture {
  const g = self.gpu!;
  const cur = g.tex[key];
  if (cur.width === w && cur.height === h) return cur;
  cur.destroy();
  g.tex[key] = createCaptureTexture(g.device, key, w, h);
  self.captureVersion++;
  return g.tex[key];
}

/** One capture frame: decode RGB, upload depth / mask / confidence, then publish the pose. */
async function ingestStage3View(self: Stage3View, f: CapturedFrame): Promise<void> {
  if (!ensureGpuStage3View(self)) return;
  try {
    assertArkitConventions(f.meta.conventions);
    self.errors.capture = null;
  } catch (e) {
    self.errors.capture = String(e);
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
  const g = self.gpu; // may have been released while decoding
  if (!g) {
    img?.close();
    return;
  }
  const depth = section(f, 'depth');
  const rgbOk = !!img && isSaneSize(img.width, img.height);
  const depthOk =
    depth?.format === 'f32' && isSaneSection(depth.width, depth.height, depth.data.byteLength, 4);
  if (shouldDropFrame({ hasRgb: self.hasRgb, hasDepth: self.hasDepth, rgbOk, depthOk })) {
    // Keep pose and textures paired: this frame would put its pose on the old depth / RGB.
    img?.close();
    self.droppedFrames++;
    return;
  }
  if (img && rgbOk) {
    const t = replaceTextureStage3View(self, 'rgb', img.width, img.height);
    g.device.queue.copyExternalImageToTexture(
      { source: img.source as GPUCopyExternalImageSource },
      { texture: t },
      [img.width, img.height],
    );
    self.hasRgb = true;
  }
  img?.close();
  if (depth && depthOk) {
    const t = replaceTextureStage3View(self, 'depth', depth.width, depth.height);
    g.device.queue.writeTexture(
      { texture: t },
      sectionAsFloat32(depth) as Float32Array<ArrayBuffer>,
      { bytesPerRow: depth.width * 4 },
      [depth.width, depth.height],
    );
    self.hasDepth = true;
  }
  for (const [name, key] of [
    ['personMask', 'mask'],
    ['confidence', 'confidence'],
  ] as const) {
    const s = section(f, name);
    if (s?.format === 'u8' && isSaneSection(s.width, s.height, s.data.length, 1)) {
      const t = replaceTextureStage3View(self, key, s.width, s.height);
      g.device.queue.writeTexture(
        { texture: t },
        s.data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: s.width },
        [s.width, s.height],
      );
    } else if (key === 'confidence' && g.tex.confidence.width !== 1) {
      resetConfidenceStage3View(self);
    } else if (key === 'mask' && g.tex.mask.width !== 1) {
      resetMaskStage3View(self); // never pair an old person mask with this frame's pose
    }
  }
  const ro = resolveOrientationResolver(self.orientation, f.meta, {
    source: f.source,
    receivedAt: f.receivedAt,
  });
  self.state.orientation = ro.orientation;
  self.state.orientationSource = ro.source;
  if (self.o.uvTransformFor) {
    self.rig.uvTransform = self.o.uvTransformFor(withResolvedOrientation(f.meta, ro));
  }
  pushCaptureCameraRig(self.rig, {
    time: f.meta.timestamps.arkit,
    localMs: performance.now(),
    cameraToWorld: f.meta.cameraToWorld,
    intrinsics: f.meta.intrinsics,
  });
  self.state.framesShown++;
  self.state.lastFrameId = f.meta.frameId;
}

/** Canvas pixels follow the CSS size (a resize reconfigures only the canvas, not the targets). */
function resizeCanvasStage3View(self: Stage3View, g: Gpu): Size {
  const c = self.o.canvas;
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
export function renderSizeStage3View(self: Stage3View): Size {
  return { ...self.renderSize_ };
}

/** Where the render target lands in the canvas (letterboxed blit), canvas pixels. */
export function canvasRectStage3View(self: Stage3View): Rect {
  return letterbox(self.renderSize_, {
    width: self.o.canvas.width,
    height: self.o.canvas.height,
  });
}

/** After the host submitted the graph frame (the canvas holds this frame). */
function afterSubmitStage3View(self: Stage3View): void {
  const g = self.gpu;
  if (g && self.frameGpuWallMs) {
    const sink = self.frameGpuWallMs;
    const t0 = performance.now();
    void g.device.queue.onSubmittedWorkDone().then(() => {
      sink.push(performance.now() - t0);
      if (sink.length > 20_000) sink.splice(0, sink.length - 20_000);
    });
  }
  self.afterFrame?.();
}

/**
 * One host frame (before the graph frame): rig + Camera buffer at the RENDER size, the capture
 * texture views, then the inputs the graph hands to the passes (`ctx.view.camera`). Pass time
 * = the host clock (HostFrame.time, T404: one clock with the Engine); pass `dt` = the
 * SIMULATION dt (`steps * fixedDt`, 0 on a frame without a step): VFX lanes and the field
 * depend on it only. The rig's pose interpolation keeps the page clock (capture arrival times
 * are performance.now based).
 */
function tickStage3View(self: Stage3View, f: HostFrame): void {
  const src = self.o.scene?.() ?? null;
  syncSceneSystems(self.systems, src);
  syncSceneLights(self.lights, src, self.o.resolveParam);
  syncSceneCameras(self.cameras, src, appSceneRegistry);
  const g = ensureGpuStage3View(self);
  if (!g) {
    self.inputs = null;
    self.viewInputs = null;
    return;
  }
  const canvas = resizeCanvasStage3View(self, g);
  const size = viewRenderSizeRenderHost(self.o.host, canvas, self.scale);
  self.renderSize_ = size;
  // C401: the capture side (the iPhone Camera's pose / lens), then the scene's Main Camera
  const captureView = captureViewCameraRig(self.rig, performance.now(), size.width, size.height);
  const picked = updateSceneCameras(
    self.cameras,
    {
      capture: captureView,
      captureOn: self.systems.capture,
      dt: f.dt,
      aspect: size.width > 0 && size.height > 0 ? size.width / size.height : 1,
      resolveParam: (id) => self.o.resolveParam?.(id),
    },
    appSceneRegistry,
  );
  const cam = frameCameraRig(
    self.rig,
    captureView,
    picked.view,
    picked.mode,
    size.width,
    size.height,
  );
  self.state.mode = picked.mode;
  self.state.firstPersonWeight = cam.firstPersonWeight;
  self.state.live = self.cameras.live;
  self.state.liveName = liveName(self.cameras);
  self.lastCam = cam;
  // T419c: dynamic resolution draws into the active rect; the shaders map pixels with its size
  const drawCam = activeCameraFrame(cam, dynResScaleRenderHost(self.o.host, GAME_VIEW));
  self.activeSize_ = { width: drawCam.outputWidth, height: drawCam.outputHeight };
  packCamera(drawCam, self.camData);
  g.device.queue.writeBuffer(g.camBuf, 0, self.camData);
  if (self.o.cube?.autoPlace && !self.cubePass.model && cam.hasCapture) placeCubeStage3View(self);

  const capture: CaptureTextures = {
    // rgb through its rgba8unorm-srgb view: passes sample linear values (T405)
    rgb: captureTextureView(g.tex.rgb, 'rgb'),
    depth: captureTextureView(g.tex.depth, 'depth'),
    mask: captureTextureView(g.tex.mask, 'mask'),
    confidence: captureTextureView(g.tex.confidence, 'confidence'),
    hasRgb: self.hasRgb,
    hasDepth: self.hasDepth,
    frameId: self.state.lastFrameId,
    version: self.captureVersion,
  };
  self.inputs = { cam, cameraBuffer: g.camBuf, capture };
  self.viewInputs = drawCam === cam ? self.inputs : { ...self.inputs, cam: drawCam };
}
