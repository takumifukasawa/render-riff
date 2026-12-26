/**
 * Engine side of the stage-3 view (T403): everything the React shell used to build in its effect
 * (the imperative Stage3View on the render host, VFX layer, field, params +
 * MIDI bindings, view-throttle follower, dev / test hooks) now lives here and is driven by the
 * engine service (host/engine-service.ts) through protocol messages. The React shell only mounts
 * the canvas surface and renders the HUD from `hud.tick` events.
 */
import { iphoneTrackingState, type IphoneFeed, type VfxInstance } from '@render-riff/scene';
import type { EffectiveValues } from '../host/effective-values';
import {
  type ParamValue,
  type ParamRegistry,
  type ParamSet,
  type ResolvedParam,
  setParam,
  getParam,
  setParamAny,
  snapshotParams,
  applyParamValues,
  createParamRegistry,
  registerParamSet,
  resolveParam,
  canonicalParamId,
  setParamAliases,
  createControlBindings,
  checkControlBindings,
  applyControlSlots,
} from '@render-riff/params';
import { createSharedResourceRegistry } from '@render-riff/gpu-pass';
import {
  createFreeWorld,
  latchFreeWorld,
  freeWorldOffset,
  THROTTLE_PARAM,
  reanchorFreeWorld,
  setThrottleVfxLayer,
  laneDefVfxLayer,
  FREE_PARTICLES_EFFECT_ID,
  resetVfxLayer,
  burstVfxLayer,
  clearBurstsVfxLayer,
  captureLiveVfxLayer,
  laneIdsVfxLayer,
  paramsVfxLayer,
  statsVfxLayer,
  disposeVfxLayer,
  opaqueViewVfxLayer,
  castsShadowsVfxLayer,
} from '@render-riff/vfx';
import type { MeshMaterialSource } from './scene/mesh-material-source';
import type { SdfPairSource } from './scene/sdf-pair-source';
import { LIGHTING_PARAMS } from './scene/lighting-params';
import { SHADOW_PARAMS } from './scene/shadow-params';
import { SDF_PARAMS } from './scene/sdf-params';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import { orientationUvTransform } from '../../../shared/orientation';
import type { CaptureApi, SketchApi } from '../../../shared/preload-api';
import type { CaptureSource } from '../capture/capture-source';
import type { EditorDiagnostic } from '../editor/diagnostics';
import {
  FIELD_FUNCTION_ID,
  FREE_PARTICLES_FUNCTION_ID,
  vfxModuleFunctionId,
} from '../functions/function-table';
import { getVfxDocs } from './vfx/vfx-docs-boot';
import { vfxDocModuleFilesOf } from './vfx/vfx-docs';
import { loadFieldSource, loadLaneSources } from './function-apply';
import type { Engine } from '../engine/engine';
import { setFreeParticlesPausedEngine } from '../engine/engine';
import type { FramePatch, Stage3Hud, Stage3Input } from '../host/protocol';
import type { RenderHost } from '../host/render-host';
import { followFileParamSets } from '../host/file-param-sets';
import { FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import type { EffectiveMidiTargets } from '../../../shared/project-midi';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';
import { BACKGROUND_DEBUG_MODES } from './background/params';
import { bindCameraParams } from './camera/camera-params';
import {
  captureFreshCameraRig,
  capturePoseCameraRig,
  sampleCapturePoseCameraRig,
} from './camera/camera-rig';
import { restartSceneCameras } from './camera/scene-cameras';
import type { OrientationMode } from './camera/pose-orientation';
import { setActiveFieldPass } from './field/active-field';
import { createAppField, type FieldAction } from './field/field';
import { installStage3TestHook, STAGE3_TEST_HOOK } from './test-hook';
import {
  effectDefForLane,
  effectModulesForLane,
  laneAddedVfx,
  laneSettled,
  onLaneEffectSeeded,
  seedLaneEffect,
  setActiveVfxLayer,
} from './vfx/active-layer';
import { loadEffectFile } from './vfx/lane-effects';
import {
  createSceneLanes,
  laneInstancesFor,
  midiTargetsForLanes,
  runnableVfxInstances,
  sceneVfxInstances,
  syncSceneLanes,
  restartLaneParams,
  warnDroppedOverrides,
  writeLaneHosts,
  type SceneLanes,
} from './vfx/scene-lanes';
import { syncLaneTransforms } from './vfx/lane-transforms';
import { freeLaneAliases, freeLaneIds, freeLaneOwner, placeFreeLanes } from './vfx/free-lanes';
import { freeLaneRun } from '../host/free-particles-source';
import { initialLaneThrottle, installVfxDevHook, VFX_FREE_ON } from './vfx/dev';
import { laneControlSpecs } from './vfx/lane-controls';
import {
  followerOfSet,
  updateViewThrottleFollower,
  disposeViewThrottleFollower,
} from './vfx/view-throttle';
import { createAppVfxLayer } from './vfx/vfx-layer';
import { applyStage3Input } from './view/input';
import type { SceneSurfaces, SceneViewSettings } from './view/scene-view';
import type { GameTabSurface } from './view/game-tab-view';
import {
  createStage3View,
  orientationModeStage3View,
  setOrientationModeStage3View,
  startStage3View,
  setMonitorCanvasStage3View,
  setSceneSurfacesStage3View,
  setGameTabSurfaceStage3View,
  actStage3View,
  gameInputStage3View,
  sceneStage3View,
  getStateStage3View,
  stopStage3View,
} from './view/stage3-view';
import {
  statsFieldDebugPass,
  statsFieldPass,
  releaseUpdateFieldPass,
  updateSentFieldPass,
} from '@render-riff/field';
import type { SceneSystemsSource } from './scene/scene-systems';

/** Dev: VITE_CAMERA_VIEW=1 opens the view at startup (and connects to VITE_CAPTURE_TARGET if set). */
export const STAGE3_AUTOSHOW = import.meta.env['VITE_CAMERA_VIEW'] === '1';
/** Dev: VITE_CAMERA_VIEW_CUBE=<distance>[,<size>] auto-places the M2 cube on the first capture frame. */
const DEV_CUBE = parseDevCube(import.meta.env['VITE_CAMERA_VIEW_CUBE'] as string | undefined);
/** Dev: VITE_CAMERA_VIEW_DEBUG=depth|occlusion|points starts in that background debug view. */
const DEV_DEBUG = BACKGROUND_DEBUG_MODES.find(
  (m) => m === import.meta.env['VITE_CAMERA_VIEW_DEBUG'],
);

function parseDevCube(v: string | undefined): { distance: number; size?: number } | null {
  if (!v) return null;
  const [d, sz] = v.split(',').map(Number);
  if (!(d! > 0)) return null;
  return sz! > 0 ? { distance: d!, size: sz! } : { distance: d! };
}

/**
 * F6-4: the iPhone capture the view uses (the output window: `window.api.capture` and the debug
 * view's source, `capture/view/source.ts`). Absent parts = no capture: no frames, never linked.
 */
export type Stage3Capture = {
  /** The capture utility's status (a paused clip holds the iPhone Camera). */
  onStatus?: CaptureApi['onStatus'];
  /** The frame source (live + recorded), asked for when the view opens. */
  source?: () => CaptureSource | null;
};

/** VM1: which param each MIDI slot drives (midi/targets-store.ts). */
export type MidiTargetsSource = {
  get: () => Pick<EffectiveMidiTargets, 'targets' | 'custom'>;
  subscribe: (cb: () => void) => () => void;
};

export interface Stage3RuntimeDeps {
  canvas: HTMLCanvasElement;
  host: RenderHost;
  engine: Engine;
  compile: ((req: CompileRequest) => Promise<CompileResponse>) | null;
  sketch: SketchApi | undefined;
  /** F6-4: the iPhone capture (absent = none). */
  capture?: Stage3Capture | undefined;
  /** The engine side's mirror of the 16 MIDI slots (fed by `midi.slots`). */
  midiSlots: () => Float32Array;
  onMidiSlots: (cb: (slots: Float32Array) => void) => () => void;
  /** VM1: what each MIDI slot drives now, and its changes. Absent = the built-in defaults. */
  midiTargets?: MidiTargetsSource | undefined;
  /** Diagnostics of an editable function (lane `update`, `fieldUpdate`) -> `function.diagnostics`. */
  onDiagnostics: (functionId: string, list: readonly EditorDiagnostic[]) => void;
  /** Scene view settings when the scene view opens (the engine service keeps them). */
  sceneSettings?: () => SceneViewSettings;
  /** SC02: the scene this window renders (the engine service's scene mirror). */
  scene?: () => SceneSystemsSource | null;
  /** RF02: `scene.input` messages the editor sent that were handled so far (sent with each tab frame). */
  sceneInputs?: () => number;
  /** SA04b: the scripts' override patch the scene renders with (sent with each tab frame). */
  sceneOverrides?: () => FramePatch | null;
  /** TBR2 (0031 D16): the selection's effective values (sent with each tab frame). */
  sceneEffective?: () => EffectiveValues | null;
  /** M2b: the project's material files. */
  materials?: MeshMaterialSource | undefined;
  /** T416: the applied `map(p)` pipeline of an SDF map file (null = not compiled yet). */
  sdfPipeline?: (file: string, device: GPUDevice) => GPURenderPipeline | null;
  /** M4S: the pipelines of the map files shaded by a material's GLSL. */
  sdfPairs?: SdfPairSource | undefined;
  /** R416: the engine service's `particles.*` set (MIDI target `particles.reset`). */
  particlesReset?: ParamSet;
  /** C403: the engine service's `scene.*` set (MIDI target `scene.restart`). */
  sceneRestart?: ParamSet;
  /** P404: the engine service's `play.*` triggers (MIDI targets `play.toggle` / `standalone` / `stop`). */
  playTriggers?: ParamSet;
  /** RV04: the engine service's `camera.switch.*` triggers (MIDI targets `camera.switch.next` / `previous`). */
  cameraTriggers?: ParamSet;
}

export interface Stage3Runtime {
  input(i: Stage3Input): void;
  /**
   * The game monitor window's canvas (T421) or null when it closed: the game view is presented
   * into it too.
   */
  setGameMonitor(canvas: HTMLCanvasElement | null): void;
  /**
   * SC08: where the scene view draws (the editor tab's off-screen canvas and / or the scene
   * monitor window); none = closed (removed from the graph).
   */
  setSceneSurfaces(surfaces: SceneSurfaces): void;
  /**
   * GV01: the Game view tab's preview surface (a second Main Camera render at the tab's chosen
   * size, decision 0020 addendum); null = none (the tab copies the output canvas).
   */
  setGameTabSurface(surface: GameTabSurface | null): void;
  /** Input from the scene tab / monitor (protocol `scene.input`): its camera, and C / B / O. */
  sceneInput(i: Stage3Input): void;
  setSceneSettings(s: SceneViewSettings): void;
  /** RF02: the scene document changed: the Scene view renders every frame for a moment. */
  boostScene(): void;
  setOrientationMode(m: OrientationMode): void;
  fieldAction(a: FieldAction): void;
  reanchorFree(): void;
  /** R416 `particles.reset`: every VFX lane kills its particles on its next step (they respawn). */
  resetParticles(): void;
  /** SC04b `burst(vfx, n)`: n particles on VFX lane `lane`'s next step; false = no such lane. */
  burstVfx(lane: string, n: number): boolean;
  /** RC01 (C2): drop the bursts no lane step consumed yet (a script Restart / Stop). */
  clearBursts(): void;
  /** RC01 (CC2): the VFX lanes have a live capture to spawn from (as of the last step). */
  captureLive(): boolean;
  /**
   * C403 Restart: this view's params back to the values it was created with (a VFX lane's: the
   * effect file's values with the entity's overrides, as they are now; the host post / panic /
   * trigger sets are the engine service's), the VFX lanes respawned and the cameras' runtime
   * state (Orbit / Follow lag, a blend in flight) forgotten. No GPU object is rebuilt.
   */
  restart(): void;
  /** Set a registry param by global id; false when unknown. */
  setParam(id: string, value: ParamValue): boolean;
  /** SA03: a registry param's value by global id (undefined when unknown). */
  readParam(id: string): ParamValue | undefined;
  /** TL18: a registry param's set by global id (the timeline's param write port holds it). */
  resolveParam?(id: string): ResolvedParam | null;
  /**
   * FU3: the id `id` is saved and written under: `vfx.free-particles.*` = the first free-particles
   * entity's param; any other id as it is.
   */
  canonicalParamId?(id: string): string;
  /** FU3: another object whenever a cached `resolveParam` answer may be out of date (lanes changed). */
  paramsKey?(): object;
  /** TB7b: the view's param registry (`params.declared` lists it while the view is open). */
  paramRegistry?: ParamRegistry;
  /**
   * SC01: the phone as the iPhone module (`render-riff/iphone`) reads it now: the capture pose
   * (the one the Game view renders from; null: no pose yet) and the tracking state.
   */
  iphoneFeed(): IphoneFeed;
  /**
   * RX1: what this view still has to hand to the compiler (empty: every shader it needs was sent;
   * the sent ones are counted by the compile record). A file that cannot be read or does not
   * validate is not pending.
   */
  pendingShaders(): string[];
  snapshot(): Stage3Hud;
  dispose(): void;
}

/**
 * Open the stage-3 view. FU3: the free particles are lanes here, so the Engine's own lane rests
 * while the view is open: from the moment it is complete until `dispose`, whatever fails in
 * between. A creation that throws takes down what it had set up (the next one starts clean).
 */
export function createStage3Runtime(d: Stage3RuntimeDeps): Stage3Runtime {
  const undo: (() => void)[] = [];
  let runtime: Omit<Stage3Runtime, 'dispose'>;
  try {
    runtime = buildStage3Runtime(d, undo);
  } catch (e) {
    runUndo(undo);
    throw e;
  }
  setFreeParticlesPausedEngine(d.engine, true);
  return {
    ...runtime,
    dispose: () => {
      setFreeParticlesPausedEngine(d.engine, false);
      runUndo(undo);
    },
  };
}

/** Run the steps last to first, each once; one that throws is logged and does not stop the rest. */
function runUndo(undo: (() => void)[]): void {
  for (const step of undo.splice(0).reverse())
    try {
      step();
    } catch (e) {
      console.error('[stage3] closing the view: a step failed', e);
    }
}

/** `undo`: gets one step per thing set up, in creation order. */
function buildStage3Runtime(
  d: Stage3RuntimeDeps,
  undo: (() => void)[],
): Omit<Stage3Runtime, 'dispose'> {
  const { canvas } = d;
  // Shared GPU buffers between passes (T308 contract): the field provides, lanes / debug read.
  const shared = createSharedResourceRegistry();
  // G1d: one lane per scene entity that runs an effect file (lane id = entity id)
  const startInstances = sceneVfxInstances(d.scene?.());
  const wantLanes = runnableVfxInstances(startInstances);
  const initialLanes = laneInstancesFor(
    wantLanes,
    effectDefForLane,
    effectModulesForLane,
  ).instances;
  // the built-ins' project files are being read: a lane may still run the shipped effect
  let readingEffects = true;
  let sceneLanes: SceneLanes | null = null;
  const layer = createAppVfxLayer({
    instances: initialLanes,
    initialThrottle: initialLanes.map((i) => initialLaneThrottle(i.def.id)),
    shared,
    deferred: true, // T414: the Voxels are lit through the G-buffer
    // FU2: resolution / midi[16] of this frame, also for a lane's first step
    beforeSteps: (l) => {
      hostValues.width = c.renderSize_.width;
      hostValues.height = c.renderSize_.height;
      hostValues.midi = d.midiSlots();
      writeLaneHosts(l, hostValues);
    },
  });
  undo.push(() => {
    disposeVfxLayer(layer);
    setActiveVfxLayer(null);
  });
  // The editor applies lane edits through this layer; saved lane sources go live on open.
  setActiveVfxLayer(layer);
  void loadLaneSources(d.sketch).finally(() => (readingEffects = false));
  undo.push(installVfxDevHook(layer));
  // the field is closed after the view (whose passes use it)
  let field: ReturnType<typeof createAppField> | null = null;
  undo.push(() => {
    field?.dispose();
    setActiveFieldPass(null);
  });
  const c = createStage3View({
    canvas,
    host: d.host,
    source: d.capture?.source?.() ?? null,
    uvTransformFor: orientationUvTransform,
    cube: DEV_CUBE ? { ...DEV_CUBE, autoPlace: true } : undefined,
    background: DEV_DEBUG ? { debug: DEV_DEBUG } : undefined,
    // Input arrives as `stage3.input` messages (the UI binds the DOM, see attachStage3Input).
    domInput: false,
    scene: d.scene,
    sceneInputs: d.sceneInputs,
    sceneOverrides: d.sceneOverrides,
    sceneEffective: d.sceneEffective,
    materials: d.materials,
    sdfPipeline: d.sdfPipeline,
    sdfPairs: d.sdfPairs,
    // T414: a light intensity given as `{ param }` reads this view's registry (C401: the Orbit
    // camera's yaw / pitch / distance too)
    resolveParam: (id) => {
      const v = readParam(id);
      return typeof v === 'number' ? v : undefined;
    },
    // C401: the Game view's mouse / keys write the live Orbit camera's params
    setParam: (id, value) => setParamById(id, value),
  });
  undo.push(() => stopStage3View(c));
  // 3D grid field (T308): transparent slot BEFORE the lanes (they read / splat this frame's
  // field); its debug views in the overlay slot.
  const fieldCtl = createAppField({
    shared,
    compile: d.compile,
    pose: () => capturePoseCameraRig(c.rig),
    midiSlots: d.midiSlots,
    onDiagnostics: (list) => d.onDiagnostics(FIELD_FUNCTION_ID, list),
    // RX1: the default is not compiled before the project's own file is known: an export's shader
    // table holds only the file's text, so the web player would ask for a shader it does not have
    holdUpdate: d.sketch !== undefined,
  });
  field = fieldCtl;
  setActiveFieldPass(fieldCtl.pass);
  let readingField = true;
  void loadFieldSource(d.sketch).finally(() => {
    readingField = false;
    releaseUpdateFieldPass(fieldCtl.pass);
  });
  c.passes.add(fieldCtl.pass);
  c.passes.add(fieldCtl.debug, { scene: true });
  // VFX lanes: transparent slot, after the cube (opaque) and background filled the depth.
  c.passes.add(layer, { scene: true }); // simulate once (compute node), draw per view
  // T414: lit lanes (Voxels) draw into the G-buffer in the opaque queue, before the lighting
  // T415: ... and cast into the shadow map (`drawShadow`); their bounds are GPU-side only
  c.passes.add(opaqueViewVfxLayer(layer), { scene: true });
  c.unboundedCasters = () => castsShadowsVfxLayer(layer);
  // FU3: `vfx.free-particles.world.*`: where every free-particles lane is placed (free-lanes.ts)
  const freeWorld = createFreeWorld();
  const freePoses = () => ({
    phone: capturePoseCameraRig(c.rig),
    // No phone pose yet: anchor in front of the game camera (not the origin).
    camera: c.lastCam?.invView ?? null,
  });
  let entityWorlds: ReadonlyMap<string, ArrayLike<number>> = new Map();
  // Params of this view (namespaces `background`, `vfx.<lane>`), driven by the MIDI targets.
  const params = createParamRegistry();
  registerParamSet(params, c.background);
  registerParamSet(params, c.lighting); // T414 `lighting.*`
  registerParamSet(params, c.shadowParams); // T415 `shadow.*`
  registerParamSet(params, c.sdfParams); // T416 `sdf.*`
  registerParamSet(params, freeWorld.params); // before the lanes: its ids are taken first
  // An entity id can make a lane's namespace one that is taken (`free-particles.world`): that lane
  // runs with the values the scene gives it, its params have no global ids.
  function registerLane(set: ParamSet): () => void {
    if (!params.sets.has(set.id)) return registerParamSet(params, set);
    console.warn(
      `[vfx] entity ${set.id.replace(/^vfx\./, '')}: the ids ${set.id}.* are reserved, so its live params (Throttle, MIDI, timeline) cannot be reached; give the entity another id`,
    );
    return () => {};
  }
  sceneLanes = createSceneLanes(
    layer,
    {
      defFor: effectDefForLane,
      modulesFor: effectModulesForLane,
      register: registerLane,
      added: (id, effect) => {
        laneAddedVfx(id, effect);
        if (effect === FREE_PARTICLES_EFFECT_ID && VFX_FREE_ON) {
          // the dev flag also starts the lane of a scene that arrives after the view opened
          setThrottleVfxLayer(layer, id, 1);
          laneStart.set(paramsVfxLayer(layer, id), 1);
        }
      },
      settled: (id) => !readingEffects && laneSettled(id),
      missing: (effect) => {
        if (requestedEffects.has(effect) || !d.sketch) return;
        requestedEffects.add(effect);
        void loadEffectFile(d.sketch.load.bind(d.sketch), effect, seedLaneEffect).finally(() =>
          readEffects.add(effect),
        );
      },
    },
    (id) => paramsVfxLayer(layer, id),
  );
  const requestedEffects = new Set<string>();
  /** The requested effects whose file was read and compiled, or failed. */
  const readEffects = new Set<string>();
  const pendingShaders = (): string[] => {
    const out: string[] = [];
    if (readingEffects) out.push('the effect files of the built-in lanes');
    if (readingField || !updateSentFieldPass(fieldCtl.pass)) out.push('fieldUpdate');
    // the scene's lanes as of now: a frame may not have asked for a new entity's effect yet
    const wanted = d.sketch ? runnableVfxInstances(sceneVfxInstances(d.scene?.())) : [];
    for (const effect of new Set(wanted.map((i) => i.effect)))
      if (effectDefForLane(effect) === null && !readEffects.has(effect))
        out.push(`effect ${effect}`);
    return out;
  };
  let lanesRevision: number | null = null;
  undo.push(onLaneEffectSeeded(() => (lanesRevision = null)));
  // FU3: `vfx.free-particles.*` = second ids of the first free-particles entity's params. Set again
  // when that entity or the effect it runs changed; bindings that keep a resolved param (the
  // timeline) look at `paramsKey`.
  let freeOwner = freeLaneOwner(startInstances);
  let paramsKey: object = {};
  let aliasedDef: unknown = null;
  let aliasedOwner: string | null = null;
  function followFreeOwner(): void {
    const running = freeOwner !== null && laneIdsVfxLayer(layer).includes(freeOwner);
    const def = running ? laneDefVfxLayer(layer, freeOwner!) : freeLaneRun().def;
    if (aliasedDef === def && aliasedOwner === freeOwner) return;
    aliasedDef = def;
    aliasedOwner = freeOwner;
    if (setParamAliases(params, freeLaneAliases(freeOwner, def))) paramsKey = {};
  }
  followFreeOwner();
  // FU2: what the free-particles module reads as resolution / midi[16] (audio[8]: 0, as in stage 1)
  const hostValues = { width: 0, height: 0, midi: d.midiSlots() };
  // G1d: the lanes follow the scene (checked once per frame, on the scene mirror's revision)
  function followScene(lanes: SceneLanes): void {
    const src = d.scene?.() ?? null;
    const rev = src ? src.revision : -1;
    if (rev === lanesRevision) return;
    lanesRevision = rev;
    const instances = sceneVfxInstances(src);
    const want = runnableVfxInstances(instances);
    const changed = syncSceneLanes(lanes, layer, want);
    entityWorlds = syncLaneTransforms(layer, src); // VI3: every lane at its entity's world matrix
    freeOwner = freeLaneOwner(instances);
    followFreeOwner(); // before the bindings check their ids
    // a lane added / removed: the MIDI targets bind again (they may name it)
    if (changed.added.length > 0 || changed.removed.length > 0) {
      paramsKey = {};
      bindMidi(want);
    }
  }
  c.passes.add({
    name: 'vfx-scene-lanes',
    slot: 'opaque',
    prepare: (ctx) => {
      if (!sceneLanes) return;
      warnDroppedOverrides(sceneLanes, layer);
      followScene(sceneLanes);
      followFreeOwner(); // a rebuilt effect may name its render module differently
      placeFreeLanes(layer, freeWorld, entityWorlds, freePoses, ctx.dt);
    },
    // no encode: the graph writes no timer marker for it (an extra marker skews the Apple GPU
    // stamps: sdf.spec A5 read the SDF pass cost on other passes)
  });
  registerParamSet(params, fieldCtl.pass.params);
  // Host post chain (`bloom.*`, `tonemap.*`, T407): MIDI-bindable from this view's targets too.
  for (const set of d.host.post.sets) registerParamSet(params, set);
  // the project's post passes (`post.<id>.*`) and materials (`material.<id>.*`), which come and go
  undo.push(followFileParamSets(d.host.post, params));
  // Panic (T410): bound by the engine service as well (works without this view); same ParamSet.
  registerParamSet(params, d.host.panic.set);
  // R416: `particles.reset` (a trigger the engine service polls); same ParamSet
  if (d.particlesReset) registerParamSet(params, d.particlesReset);
  // C403: `scene.restart` (a trigger the engine service polls); same ParamSet
  if (d.sceneRestart) registerParamSet(params, d.sceneRestart);
  // P404: `play.*` (triggers the engine service polls); same ParamSet
  if (d.playTriggers) registerParamSet(params, d.playTriggers);
  // RV04: `camera.switch.*` (triggers the engine service polls); same ParamSet
  if (d.cameraTriggers) registerParamSet(params, d.cameraTriggers);
  // Output fit (crop / letterbox, crop offset): MIDI-bindable, applied to the rig live.
  const cam = bindCameraParams(c.rig, {
    get: () => orientationModeStage3View(c),
    set: (m) => setOrientationModeStage3View(c, m),
  });
  undo.push(() => cam.dispose());
  // The O key (and the panel buttons) change the view's mode: keep the param (MIDI) in step.
  c.onOrientationMode = (m) => setParam(cam.params, 'orientationMode', m);
  registerParamSet(params, cam.params);
  // View transition: the PointCloud lane's Throttle follows the background weight (C401: the
  // composited cameras' blend weight; manual wins).
  const pointCloudSet = () => layer.lanes.find((l) => l.ctl.id === 'pointcloud')?.params ?? null;
  let follower = followerOfSet(null, pointCloudSet());
  undo.push(() => {
    if (follower) disposeViewThrottleFollower(follower);
  });
  c.passes.add({
    name: 'view-throttle-link',
    slot: 'opaque',
    prepare: () => {
      follower = followerOfSet(follower, pointCloudSet()); // the scene adds / removes the lane
      if (follower) updateViewThrottleFollower(follower, c.state.mode, c.state.firstPersonWeight);
    },
    // empty, but needed: it writes a timer marker, and without that one the Apple GPU stamps put the
    // SDF pass's cost on another pass (sdf.spec A5 read 0.03 ms instead of about 7)
    encode: () => {},
  });
  // MIDI slot -> param (only slots that change after this point move their param).
  // G1d: the targets follow the lane entities (old `vfx.<effect>.*` ids); bound again when the
  // scene adds / removes a lane. Each warning is logged once.
  const midiWarned = new Set<string>();
  let bindings: ReturnType<typeof createControlBindings>;
  let boundLanes: readonly VfxInstance[] = wantLanes;
  function bindMidi(lanes: readonly VfxInstance[]): void {
    boundLanes = lanes;
    const m = d.midiTargets?.get();
    const r = midiTargetsForLanes(m?.targets ?? DEFAULT_MIDI_TARGETS, lanes, m?.custom);
    bindings = createControlBindings(params, r.targets, d.midiSlots());
    for (const e of [...r.warnings, ...checkControlBindings(bindings)]) {
      if (midiWarned.has(e)) continue;
      midiWarned.add(e);
      console.warn(`[midi] ${e}`);
    }
  }
  bindMidi(wantLanes);
  undo.push(d.onMidiSlots((slots) => applyControlSlots(bindings, slots)));
  // VM1: bound again with the live slot values as the baseline: no param moves until its knob does
  if (d.midiTargets) undo.push(d.midiTargets.subscribe(() => bindMidi(boundLanes)));
  // C403: what Restart puts back: this view's own sets as created (the shared host post / panic /
  // trigger sets excluded: the engine service resets those)
  const serviceSets = new Set<ParamSet>([
    ...d.host.post.sets,
    ...d.host.post.files.sets,
    d.host.panic.set,
    ...(d.particlesReset ? [d.particlesReset] : []),
    ...(d.sceneRestart ? [d.sceneRestart] : []),
    ...(d.playTriggers ? [d.playTriggers] : []),
    ...(d.cameraTriggers ? [d.cameraTriggers] : []),
  ]);
  // VI1c: the lanes' sets go back to their defaults of that moment instead (`restartLaneParams`)
  const laneSets = new Set(laneIdsVfxLayer(layer).map((id) => paramsVfxLayer(layer, id)));
  const laneStart = new Map<ParamSet, number>();
  for (const i of initialLanes) {
    const throttle = initialLaneThrottle(i.def.id);
    if (throttle > 0) laneStart.set(paramsVfxLayer(layer, i.id), throttle);
  }
  const startValues = [...params.sets.values()]
    .filter((set) => !serviceSets.has(set) && !laneSets.has(set))
    .map((set) => ({ set, values: snapshotParams(set) }));
  if (STAGE3_TEST_HOOK)
    undo.push(
      installStage3TestHook(c, canvas, {
        running: () => freeLaneIds(layer).length > 0,
        setThrottle: (v) => {
          if (freeOwner !== null) setThrottleVfxLayer(layer, freeOwner, v);
        },
        offset: () => {
          latchFreeWorld(freeWorld, freePoses());
          return freeWorldOffset(freeWorld);
        },
      }),
    );
  startStage3View(c);
  // C401: a paused clip holds its frame: the iPhone Camera stays usable (no staleness fallback)
  // SC01: a phone link or a clip playing is `connected` for the iPhone module
  let linked = false;
  const unCaptureStatus = d.capture?.onStatus?.((st) => {
    c.rig.held = st.playback?.active === true && st.playback.paused;
    linked = st.state === 'connected' || st.playback?.active === true;
  });
  if (unCaptureStatus) undo.push(unCaptureStatus);

  /** The running lane `vfx.free-particles.*` leads to (null: none, or its entity is switched off). */
  const freeHudLane = (): string | null =>
    freeOwner !== null && laneIdsVfxLayer(layer).includes(freeOwner) ? freeOwner : null;
  // the lane part is read per snapshot: lanes come and go with the scene (G1d)
  const hudParamIds = () => [
    ...laneControlSpecs(laneIdsVfxLayer(layer)).flatMap((s) =>
      [s.throttle, s.enabled].filter((x): x is string => x !== null),
    ),
    // FU3: the HUD row of the first free-particles lane reads its old id
    ...(freeHudLane() === null ? [] : [`vfx.${FREE_PARTICLES_LANE_ID}.${THROTTLE_PARAM}`]),
    // T415: the inspector's generated Lighting / Shadow rows show these values
    ...LIGHTING_PARAMS.params.map((p) => `lighting.${p.id}`),
    ...SHADOW_PARAMS.params.map((p) => `shadow.${p.id}`),
    ...SDF_PARAMS.params.map((p) => `sdf.${p.id}`),
  ];
  const readParam = (id: string): ParamValue | undefined => {
    const r = resolveParam(params, id);
    return r ? (getParam(r.set, r.param) as ParamValue) : undefined;
  };
  function setParamById(id: string, value: ParamValue): boolean {
    const r = resolveParam(params, id);
    if (!r) return false;
    setParamAny(r.set, r.param, value);
    return true;
  }

  return {
    input: (i) =>
      applyStage3Input(
        { camera: (x) => void gameInputStage3View(c, x), act: (a) => actStage3View(c, a) },
        i,
      ),
    setGameMonitor: (canvas) => setMonitorCanvasStage3View(c, canvas),
    setSceneSurfaces: (surfaces) => setSceneSurfacesStage3View(c, surfaces, d.sceneSettings?.()),
    setGameTabSurface: (surface) => setGameTabSurfaceStage3View(c, surface),
    sceneInput: (i) => {
      if (i.kind === 'action') actStage3View(c, i.action);
      else sceneStage3View(c)?.input(i);
    },
    setSceneSettings: (s) => void sceneStage3View(c)?.setSettings(s),
    boostScene: () => sceneStage3View(c)?.boost(),
    setOrientationMode: (m) => {
      setOrientationModeStage3View(c, m);
    },
    fieldAction: (a) => fieldCtl.act(a),
    reanchorFree: () => reanchorFreeWorld(freeWorld),
    resetParticles: () => resetVfxLayer(layer),
    burstVfx: (lane, n) => burstVfxLayer(layer, lane, n),
    clearBursts: () => clearBurstsVfxLayer(layer),
    captureLive: () => captureLiveVfxLayer(layer),
    restart: () => {
      for (const { set, values } of startValues) applyParamValues(set, values);
      restartLaneParams(layer, laneStart);
      // the PointCloud follower's "manual" memory: the restart's writes are not the operator's (the
      // scene may have lost the lane since the view opened: the web player opens it before the scene)
      if (follower) disposeViewThrottleFollower(follower);
      follower = followerOfSet(null, pointCloudSet());
      resetVfxLayer(layer);
      restartSceneCameras(c.cameras);
    },
    setParam: setParamById,
    readParam,
    resolveParam: (id) => resolveParam(params, id),
    canonicalParamId: (id) => canonicalParamId(params, id),
    paramsKey: () => paramsKey,
    paramRegistry: params,
    pendingShaders,
    iphoneFeed: () => {
      const now = performance.now();
      const pose = sampleCapturePoseCameraRig(c.rig, now);
      return {
        pose,
        state: iphoneTrackingState({
          hasPose: pose !== null,
          fresh: captureFreshCameraRig(c.rig, now),
          linked,
        }),
      };
    },
    snapshot: () => {
      const values: Record<string, ParamValue> = {};
      for (const id of hudParamIds()) {
        const v = readParam(id);
        if (v !== undefined) values[id] = v;
      }
      return {
        state: getStateStage3View(c),
        // G-R2: each lane names its effect's module functions (the HUD row shows their errors)
        lanes: statsVfxLayer(layer).map((l) => ({
          ...l,
          functions:
            l.effect === FREE_PARTICLES_EFFECT_ID
              ? [FREE_PARTICLES_FUNCTION_ID]
              : vfxDocModuleFilesOf(getVfxDocs(), l.effect).map(vfxModuleFunctionId),
        })),
        freeLane: freeHudLane(),
        field: { pass: statsFieldPass(fieldCtl.pass), debug: statsFieldDebugPass(fieldCtl.debug) },
        params: values,
      };
    },
  };
}
