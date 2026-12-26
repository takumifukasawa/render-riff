/**
 * Engine side of the UI <-> engine protocol (T403, decision 0011 #2 / #3). Owns what the React
 * tree used to reach into directly: the stage-1 apply controller (compile -> Engine, RevisionGate),
 * the editable-function apply dispatch (stage 1 / VFX lanes / field), the compiler restart, the
 * MIDI slot mirror (+ param bindings), the stage-3 runtime (open state, input, params, HUD) and the
 * 4 Hz HUD tick. Everything arrives as protocol messages on `endpoint`; nothing here imports React.
 */
import { isMonitorName, type MonitorName } from '../../../shared/monitors';
import type { PreloadApi, SketchApi } from '../../../shared/preload-api';
import type { TextureFilesApi } from '../../../shared/texture-files';
import {
  cleanSessionValues,
  createSessionSender,
  liveParams,
  type SessionValues,
} from '../../../shared/session-values';
import {
  LAST_GOOD_DYNAMIC_RESOLUTION_ID,
  LAST_GOOD_LUT_ID,
  LAST_GOOD_RESOLUTION_ID,
  LAST_GOOD_SETTING_PARAM_IDS,
  parseLastGood,
  settingParams,
  type LastGood,
  type LastGoodParam,
} from '../../../shared/last-good';
import {
  type ParamValue,
  createParamRegistry,
  registerParamSet,
  createControlBindings,
  applyControlSlots,
  resetParams,
  getParamSet,
  resolveParam,
  type ParamRegistry,
} from '@render-riff/params';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';
import {
  resetServiceSlots,
  retargetServiceSlots,
  serviceMidiTargets,
  targetsWithReset,
} from './engine-service/midi-targets';
import { isPanicMode } from './panic';
import {
  opsSceneMirror,
  restoreSceneMirror,
  snapshotSceneMirror,
  type SceneMirror,
} from '../scene/scene-mirror';

type CompilerApi = PreloadApi['compiler'];
import type { EditorDiagnostic } from '../editor/diagnostics';
import {
  FIELD_FUNCTION_ID,
  FREE_PARTICLES_FUNCTION_ID,
  POST_FULLPASS_FUNCTION_ID,
  POST_GRADE_FUNCTION_ID,
  postShaderFileOf,
  postShaderFunctionId,
  vfxModuleFileOf,
  vfxModuleFunctionId,
  sdfMapFileOf,
  sdfMapFunctionId,
  materialFunctionId,
  materialShaderFileOf,
} from '../functions/function-table';
import type { Engine } from '../engine/engine';
import {
  sdfMapFiles,
  type OverridePatch,
  type PostValue,
  type Scene,
  type ScriptRunnerStatus,
  type VfxInstance,
} from '@render-riff/scene';
import { SCRIPT_CLIENT_ORDER } from './script-output';
import {
  applySdfMaps,
  createSdfMaps,
  pendingSdfMaps,
  pipelineSdfMaps,
  statsSdfMaps,
  swapSdfMaps,
  syncSdfMaps,
  type SdfMapsStats,
} from './sdf-maps';
import {
  compiledFileOf,
  releaseGoneFileSlots,
  restoreFileSlots,
  type FileSlots,
  type FileSlotsDeps,
} from './file-slots';
import {
  applyMaterial,
  createMaterials,
  disposeMaterials,
  frameMaterials,
  materialFunctionsOf,
  pendingMaterials,
  statsMaterials,
  syncMaterials,
  watchMaterials,
  type Materials,
  type MaterialsStats,
} from './material-files';
import {
  isMaterialLiveParam,
  keepEarlyMaterialValue,
  restartMaterials,
  resumeMaterialValue,
} from './material-live';
import { isFileParamId, liveFileValues } from './file-param-sets';
import { renameFileSlot } from './file-slot-rename';
import { readsFirstMaterials } from './material-first-read';
import { isOldVariant, unreadableImages } from './material-images';
import {
  createMergedDiagnostics,
  repeatDiagnosticsOf,
  setDiagnosticsOf,
} from './merged-diagnostics';
import {
  createSdfPairs,
  disposeSdfPairs,
  frameSdfPairs,
  functionsOfSdfPairs,
  pendingSdfPairs,
  sdfPairErrors,
  statsSdfPairs,
  isSdfPairRequest,
  usesSdfPair,
  type SdfPairs,
  type SdfPairsStats,
} from './sdf-material-pairs';
import { createDrawnMaterials, scanDrawnMaterials } from './material-drawn';
import type { MaterialsReport } from './protocol/material-report';
import { FREE_PARTICLES_EFFECT_ID } from '@render-riff/features';
import type { CustomModules, EffectDef } from '@render-riff/vfx';
import { createFreeApplyCompile } from './free-particles-apply';
import {
  applyFreeFunction,
  createFreeEffect,
  goLiveFreeEffect,
  loadProjectFreeEffect,
  rebuildFreeEffect,
  setFreeEffectRebuilder,
} from './free-particles-effect';
import { freeLaneRun, setFreeLaneRun, type FreeLaneRun } from './free-particles-source';
import {
  getStatusEngine,
  subscribeEngine,
  applyComputeEngine,
  supersedeEngine,
  setMidiSourceEngine,
  stopEngine,
  initEngine,
  startEngine,
  getStatsEngine,
  resetParticlesEngine,
  type ApplyResult,
} from '../engine/engine';
import { createParticlesResetTrigger, pollParticlesResetTrigger } from './particles-reset';
import { createSceneRestartTrigger, pollSceneRestartTrigger } from './scene-restart';
import { createPlayTriggers, pollPlayTriggers } from './play-triggers';
import { createCameraTriggers, pollCameraTriggers } from './camera-triggers';
import {
  createGameTabOutput,
  linkGameTabOutput,
  offerGameTabOutput,
  setGameTabOutput,
  setPreviewGameTabOutput,
  type GameTabOutputOptions,
  statsGameTabOutput,
  type GameTabOutputStats,
} from './game-tab-output';
import type { EngineStatus } from '../engine/status';
import {
  createApplyController,
  type ApplyController,
  type ApplyOutcome,
} from '../live/apply-controller';
import {
  createApplyMetrics,
  subscribeApplyMetrics,
  samplesApplyMetrics,
  beginRunApplyMetrics,
} from '../live/apply-metrics';
import { MEASURE_COUNT, runMeasure } from '../live/measure';
import { applyFieldUpdate } from '../stage3/field/active-field';
import {
  createStage3Runtime,
  STAGE3_AUTOSHOW,
  type Stage3Capture,
  type Stage3Runtime,
  type MidiTargetsSource,
  type Stage3RuntimeDeps,
} from '../stage3/stage3-runtime';
import { applyVfxModuleFunction } from '../stage3/function-apply';
import { getVfxDocs } from '../stage3/vfx/vfx-docs-boot';
import { subscribeVfxDocs, vfxDocsModuleFiles, type VfxDocs } from '../stage3/vfx/vfx-docs';
import { effectLaneIds, laneOverridesParam } from '../stage3/vfx/active-layer';
import { foldFreeParams, freeLaneOwner } from '../stage3/vfx/free-lanes';
import { sceneVfxInstances, staleThrottleIds } from '../stage3/vfx/scene-lanes';
import { createVfxPreview, endVfxPreview, previewVfx } from './engine-service/vfx-preview';
import { vfxLiveValues } from './engine-service/vfx-live';
import { createUserPassApply, type UserPassApply } from './user-passes';
import { mergeSceneSettings } from '../stage3/view/scene-view';
import { openMonitorWindow, type MonitorWindow, type OpenMonitorOptions } from './monitor-windows';
import {
  createSceneTabOutput,
  linkSceneTabOutput,
  setSceneTabOutput,
  statsSceneTabOutput,
  noteOpSceneTabOutput,
  type SceneTabOutputOptions,
  type SceneTabOutputStats,
} from './scene-tab-output';
import { resetFrameSender, type PortLike } from './scene-tab-stream';
import {
  gizmosSettingSceneViewPartsOutput,
  setStateSceneViewPartsOutput,
} from './scene-view-parts-output';
import { pickSelection, readSelectionIds } from './selection-link';
import { appSceneRegistry } from '../scene/app-registry';
import type { FunctionApplied, MidiStateEvent, ScriptsStateEvent, VfxCallReply } from './protocol';
import { isMidiMessage, type MidiInput } from '../midi/midi-input';
import type { RenderHost } from './render-host';
import {
  acquireDeviceRenderHost,
  addClientRenderHost,
  deviceRenderHost,
  graphRenderHost,
  dynamicResolutionRenderHost,
  onDeviceRestoredRenderHost,
  renderResolutionRenderHost,
  resetFailedPassesRenderHost,
  onEveryGraphFrameRenderHost,
  restartClockRenderHost,
  setDynamicResolutionRenderHost,
  setRenderResolutionRenderHost,
  statsRenderHost,
} from './render-host';
import { isRenderResolutionPreset } from './render-resolution';
import { createPostVolumeOutput, syncPostVolume } from './post-volume';
import {
  applyPostShader,
  createPostPasses,
  disposePostPasses,
  framePostPasses,
  pendingPostPasses,
  restartPostPasses,
  savePostPassValue,
  statsPostPasses,
  watchPostPasses,
  type PostPasses,
  type PostPassesStats,
} from './post-passes';
import { createEngineContext, MIDI_SLOTS, type EngineContext } from './engine-service/context';
import { createParams } from './engine-service/params';
import { createPlay } from './engine-service/play';
import { createScripts } from './engine-service/scripts';
import { createTimeline, type TimelineFeature } from './engine-service/timeline';
import {
  createRemote,
  type RemoteHub,
  type RemoteLayoutSource,
  type RemoteStatus,
} from './engine-service/remote';
import type { RemoteTimelineOp } from '../remote/exec';
import { createRemoteStatusFeed } from './engine-service/remote-status';
import { createBrowserTimelineAudio } from './engine-service/timeline-audio-browser';
import {
  opsTimelineMirror,
  sceneSnapshotTimelineMirror,
  snapshotTimelineMirror,
} from './engine-service/timeline-mirror';
import {
  timelineHeldParams,
  timelineParamBase,
  timelineParamBases,
} from './engine-service/timeline-params';
import { timelineCoreFired } from './engine-service/timeline-core';
import type { TimelineFileEntry } from '../../../shared/timeline-files';
import type { OutputSurfaces, SurfaceName } from './surfaces';
import { canvasOutputSurfaces, subscribeOutputSurfaces, attachOutputSurfaces } from './surfaces';
import { withTransfer, type EngineEndpoint } from './transport';
import {
  createCompileRecord,
  type CompileTarget,
  notAppliedProblems,
  recordingCompile,
  exportSettingsOf,
  forgetCompiles,
  shaderTableOf,
} from './engine-service/compile-record';
import { modulesInUse } from './engine-service/compile-record-in-use';
import { setModuleCompile } from '../stage3/vfx/module-files';
import { captureFrameRenderHost, captureTransferList, passUserFunctions } from './frame-capture';
import { describeGraphRenderHost, graphDescribeOf } from './graph-describe';

const SKETCH = 'default';
const SKETCH_PATH = `sketches/${SKETCH}/acceleration.glsl`;
const HUD_MS = 250;
/** `dev.measure`: at most this many scripted applies (R401: the count comes off the port). */
export const MAX_MEASURE_COUNT = 1000;
/**
 * Last-good entries that are not params of a ParamSet (R401, decision 0011 #15 "same picture"):
 * the grade LUT file and the render resolution preset, saved in `params` under these ids.
 */
export { LAST_GOOD_LUT_ID, LAST_GOOD_RESOLUTION_ID };
const RESERVED_PARAM_IDS: ReadonlySet<string> = new Set([
  LAST_GOOD_LUT_ID,
  LAST_GOOD_RESOLUTION_ID,
]);
/**
 * Crash-loop breaker (R401): rendered host frames after the restore applies before the
 * `restoring` marker is cleared from the last-good file. R414: 10, checked every host frame (was
 * 120 on the HUD tick: a clean quit ~2 s after a start left the marker set, and the next start
 * skipped every saved source). A GPU-killing source shows on its first draws.
 */
export const RESTORE_STABLE_FRAMES = 10;
/**
 * R413: the same for an SDF map auto-load (one file, during normal editing): a shorter window,
 * checked every host frame, because a clean quit inside the window would make the next start skip
 * every saved source (a GPU-killing map shows on its first draws).
 */
export const AUTO_LOAD_STABLE_FRAMES = 10;

export interface EngineServiceDeps {
  endpoint: EngineEndpoint;
  host: RenderHost;
  engine: Engine;
  surfaces: OutputSurfaces;
  compiler: CompilerApi | undefined;
  sketch: SketchApi | undefined;
  /** M4T: the images of `textures/` (absent: the materials have none). */
  textures?: TextureFilesApi | undefined;
  /** Last-good persistence (T410): absent = nothing is saved or restored. */
  lastGood?: PreloadApi['lastGood'] | undefined;
  /**
   * P403: the live param values of the running app session (kept in main's memory): sent while the
   * page runs, loaded back after an output-window-only reload. Absent = no resume.
   */
  sessionValues?: PreloadApi['sessionValues'] | undefined;
  /** SB02: the project scripts loader (absent = no project scripts: only the app's modules run). */
  scripts?: PreloadApi['scripts'] | undefined;
  /**
   * CA4 (decision 0037 §3): the audio clock's inputs (background flag, audio list, A/V offset).
   * The clock itself needs Web Audio (absent in tests: every timeline clock is accumulated).
   */
  outputAudio?: PreloadApi['outputAudio'] | undefined;
  /**
   * F6-4: the URL of an audio file (with its mtime). Absent = the app's `rr-audio:` scheme
   * (`shared/audio-files.ts`, served by main).
   */
  audioUrl?: (file: string, mtimeMs: number) => string;
  /**
   * F6-4: the URL a project script of load generation `gen` is imported from. Absent = the app's
   * `rr-script:` scheme (`shared/scripts.ts`, served by main).
   */
  scriptUrl?: (gen: number, path: string) => string;
  /**
   * F6-4: the iPhone capture (stage-3 view): its status (a paused clip holds the iPhone Camera; a
   * link or a playing clip is `connected` for the iPhone module) and its frame source (the debug
   * view's live + recorded frames, asked for when the view opens). Absent = no capture (the
   * output window passes `window.api.capture` and `capture/view/source.ts`).
   */
  capture?: Stage3Capture;
  /**
   * F5-3b: the iPhone remote (host/engine-service/remote.ts): the capture port hub, main's layout
   * and the timeline transport (api/output/timeline.ts `runRemoteTimelineOp`). Absent = none.
   * Costs nothing until a phone opens the remote.
   */
  remote?: {
    hub: RemoteHub;
    layout: RemoteLayoutSource;
    timeline: (op: RemoteTimelineOp) => void;
  };
  /**
   * G3-1b: the effect documents for the VFX stack panel: `vfx.call` runs `call` (the output
   * window passes api/output/vfx.ts `runVfxCall`), a finished change of `docs` goes to the editor
   * as `vfx.changed`. Absent = `vfx.call` answers `noOutput`, no `vfx.changed`.
   */
  vfx?: {
    docs: VfxDocs | null;
    call(method: string, params: unknown): Promise<VfxCallReply>;
  };
  /** F6-4: version info added to `dev.measure` results (the output window: `window.api.versions`). */
  versions?: Readonly<Record<string, string>>;
  /**
   * F6-4: acquire the render host's GPU device at start. In the app the stage-1 canvas (React
   * `EngineView` -> Engine start) does it; a page without that canvas (the web player) sets this,
   * or the host loop waits for a device forever. Default false.
   */
  acquireDevice?: boolean;
  /**
   * FU4: the `freeParticles` effect the lanes and every acceleration apply start from (the web
   * player: the exported `vfx/freeParticles.vfx.json`). Absent = the shipped one; the app loads the
   * project's file through `vfx.docs` instead. VX1c: with its compiled modules.
   */
  freeEffect?: FreeLaneRun;
  /** Capture debug view open at start (dev flag VITE_CAPTURE_DEBUG_AUTOSHOW). */
  captureDebugOpen?: boolean;
  /** Stage-3 view open at start (dev flag VITE_CAMERA_VIEW). */
  stage3Open?: boolean;
  setInterval?: (cb: () => void, ms: number) => unknown;
  /**
   * The output side's MIDI input (T411: Web MIDI is read in the output window). Its slots drive
   * the mirror the Engine reads; its state goes to the editor as `midi.state`.
   */
  midi?: MidiSource;
  /**
   * VM1: what each MIDI slot drives (the defaults + the project's own assignments,
   * midi/targets-store.ts). Absent (the web player, tests) = the built-in defaults.
   */
  midiTargets?: MidiTargetsSource;
  /**
   * Register the `dev.measure` command (default: measure builds only, `VITE_RENDER_RIFF_MEASURE`
   * > 0). Off = the command does not exist on the port.
   */
  devMeasure?: boolean;
  /** SC08: scene tab canvas / snapshot (tests); default this page's document, createImageBitmap. */
  sceneTab?: SceneTabOutputOptions;
  /** P404: Game view tab snapshot (tests); default createImageBitmap. */
  gameTab?: GameTabOutputOptions;
  /** Monitor window opener (tests); default host/monitor-windows.ts on this page. */
  openMonitor?: (
    name: MonitorName,
    o: Pick<OpenMonitorOptions, 'onClosed'>,
  ) => MonitorWindow | null;
}

/** What the service needs of the MIDI input (midi/midi-input.ts `MidiInput`). */
export type MidiSource = Pick<
  MidiInput,
  | 'slots'
  | 'onMidiSlots'
  | 'onSlotsReset'
  | 'getState'
  | 'subscribe'
  | 'startLearn'
  | 'cancelLearn'
  | 'resetMapping'
  | 'receive'
  | 'setEnabled'
>;

/** Functions applied through host user pipelines (T409 post). */
const USER_PASS_FUNCTION_IDS = [POST_GRADE_FUNCTION_ID, POST_FULLPASS_FUNCTION_ID] as const;

/** T416: an SDF map file's function id (`sdf.<name>`). */
const isSdfMapId = (id: string): boolean => sdfMapFileOf(id) !== null;
/**
 * Functions that run in a file-backed slot (file-slots.ts): SDF maps, material shaders (M2b), post
 * pass shaders (G5P3).
 */
const isFileSlotId = (id: string): boolean =>
  isSdfMapId(id) || materialShaderFileOf(id) !== null || postShaderFileOf(id) !== null;

/**
 * The running texts the editor shows (as unsaved drafts where they differ from the file). M2c: a
 * material's (G5P3: a post pass's) is left out unless the editor applied it: the file on disk wins over the restored one.
 */
export const editorSources = (
  applied: ReadonlyMap<string, string>,
  userApplied: ReadonlySet<string>,
): Record<string, string> =>
  Object.fromEntries(
    [...applied].filter(
      ([id]) =>
        (materialShaderFileOf(id) === null && postShaderFileOf(id) === null) || userApplied.has(id),
    ),
  );

/** Slot meters in the editor: at most this often (ms). */
const MIDI_STATE_MS = 33;

export interface EngineService {
  /**
   * RC01 (C5): ends the scripts' hold on this service: the script runner leaves the frame loop and
   * the process-wide warn sink / iPhone source (closures over this service) are cleared.
   */
  dispose(): void;
  /** The stage-1 apply controller (null without the compiler API). Test hooks / measure only. */
  readonly controller: ApplyController | null;
  readonly engine: Engine;
  /** T409: apply of the post chain's user pipelines (null without the compiler API). */
  readonly userPasses: UserPassApply | null;
  stage3(): Stage3Runtime | null;
  /** SC01: the scene this window renders (a mirror of the editor's document). */
  readonly scene: SceneMirror;
  /** Resolves once the saved last-good document was applied (or there was none). */
  readonly restored: Promise<void>;
  /**
   * SC08: a new editor link's scene-view frame port (null = none). The Scene view tab counts as
   * closed until the editor sends `sceneTab.set` on the new link.
   */
  linkSceneTab(port: PortLike | null): void;
  /** SC08: the tab stream's state (test hooks, measurement). */
  sceneTab(): SceneTabOutputStats;
  /** T416: the SDF map files' slots (test hooks). */
  sdfMaps(): SdfMapsStats | null;
  /** M4S: the pipelines of (SDF map file, material GLSL file). */
  sdfPairs(): SdfPairsStats | null;
  /** M2b: the material files and their pipelines (null without the compiler API). Tests only. */
  materials(): MaterialsStats | null;
  /** M2d: the same materials themselves (the `material.*` API tells them what it saved). */
  materialsHandle(): Materials | null;
  /** G5P3: the passes of `post/` (null: no compiler). */
  postPasses(): PostPassesStats | null;
  /** G5P4: the same passes themselves (the `post.*` API tells them what it saved). */
  postPassesHandle(): PostPasses | null;
  /** P404: the Play state mirrored from the editor (false = Edit: behaviours paused). */
  playing(): boolean;
  /** F5-3b: the iPhone remote's state (null: no remote wired). */
  remote(): RemoteStatus | null;
  /** F5-8: the registries `params.list` / `params.set` read (the remote's lookup) and the trigger poll. */
  apiParams(): { registries: ParamRegistry[]; poll: () => void };
  /** G1c: the timeline files the output knows (their param tracks bind params). */
  timelineFiles(): Iterable<TimelineFileEntry>;
  /** SA03: the script runner's instances (test hooks, `scripts.status` later). */
  scripts(): ScriptRunnerStatus;
  /** SB02: the scripts' override patch now, a copy (test hooks). */
  scriptPatch(): OverridePatch;
  /** SB02: the project scripts' load state (test hooks; null without the loader). */
  scriptsState(): ScriptsStateEvent | null;
  /** SA08: the scene the output renders (the mirror's authored scene + the scripts' override patch). */
  liveScene(m: SceneMirror): Scene;
  /** P404: a new editor link's Game view tab frame port (null = none: the tab counts as closed). */
  linkGameTab(port: PortLike | null): void;
  /** P404: the Game view tab stream's state (test hooks). */
  gameTab(): GameTabOutputStats;
  /**
   * AI04: `cb` right after every rendered frame of the game view (its canvas: stage 3 when open,
   * else stage 1) or of the Scene view tab, until the returned remover runs. Registered only
   * while an API capture is pending.
   */
  captureTap(target: 'game' | 'scene', cb: (canvas: HTMLCanvasElement | null) => void): () => void;
  /** AI04: whether the Scene view tab renders (open tab and the stage-3 view). */
  sceneViewState(): 'open' | 'stage3Closed' | 'tabClosed';
  /** TBR3a: the entity ids the effective values are computed for (null: none known yet). */
  effectiveSelection(): readonly string[] | null;
  /**
   * TL08 (decision 0028 §6 / §9): the main director's transport: `state()` (`timeline.state`
   * with the frame's scene seq), `setPreview` (Edit Preview), `setTransport` (play / pause),
   * `seek` (answers after the frame that evaluated it). Also over the protocol.
   */
  readonly timeline: Pick<
    TimelineFeature,
    'state' | 'setPreview' | 'setTransport' | 'seek' | 'whenEvaluated' | 'settled'
  >;
}

/** Wait (bounded) until the engine has a running / ready GPU state (init done). */
function whenEngineReady(engine: Engine, timeoutMs: number): Promise<boolean> {
  const ready = (s: EngineStatus) => s.state === 'ready' || s.state === 'running';
  if (ready(getStatusEngine(engine))) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      off();
      resolve(false);
    }, timeoutMs);
    const off = subscribeEngine(engine, (s) => {
      if (!ready(s)) return;
      clearTimeout(t);
      off();
      resolve(true);
    });
  });
}

export { PLAY_REQUEST_DEDUPE_MS } from './engine-service/play';

/** The free-particles apply on a page whose Engine never starts (no stage-1 canvas). */
const appliedWithoutEngine = (revision: number): ApplyResult => ({
  kind: 'compute',
  revision,
  status: 'applied',
  messages: [],
  pipelineError: null,
  timings: { moduleMs: 0, compilationInfoMs: 0, pipelineMs: 0, firstFrameAt: null },
  deviceLost: null,
});

export function startEngineService(d: EngineServiceDeps): EngineService {
  const { endpoint, engine } = d;
  const lastGoodApi = d.lastGood;
  const sessionApi = MEASURE_COUNT > 0 ? undefined : d.sessionValues;
  const ctx: EngineContext = createEngineContext({
    endpoint,
    engine,
    stage3Open: d.stage3Open ?? STAGE3_AUTOSHOW,
    captureDebugOpen: d.captureDebugOpen ?? false,
    session: !!sessionApi,
    lastGood: !!lastGoodApi && MEASURE_COUNT <= 0,
  });
  const emitDiagnostics = (id: string, list: readonly EditorDiagnostic[]) =>
    endpoint.emit({ type: 'function.diagnostics', id, diagnostics: [...list] });

  // --- stage-1 apply controller ------------------------------------------------------------
  const compiler = d.compiler;
  // F6-3: every compile the output sends goes through one recording wrapper (export.shaders)
  const compileRecord = createCompileRecord(() => modulesInUse(getVfxDocs()));
  const compile = compiler ? recordingCompile(compileRecord, (req) => compiler.compile(req)) : null;
  setModuleCompile(compile);
  /** RX1: the start restore runs / the project's own free-particles effect is still to be sent. */
  let restoring = true;
  let readingFreeEffect = false;
  // G2c: the function is the `freeParticles` lane's acceleration module (free-particles-apply.ts)
  // FX-FP: built on the project's `vfx/freeParticles.vfx.json` (free-particles-effect.ts)
  const freeEffect = createFreeEffect(d.freeEffect?.def, d.freeEffect?.modules);
  // no compile: the default acceleration's module is built in (free-particles-source.ts)
  if (d.freeEffect) setFreeLaneRun(d.freeEffect);
  const freeApply = compile ? createFreeApplyCompile(compile, () => freeEffect) : null;
  const controller: ApplyController | null = freeApply
    ? createApplyController({
        compile: freeApply.compile,
        // FU2: what went live in the Engine goes to the stage-3 lanes of the effect too. A page
        // without the stage-1 canvas (the web player) runs no Engine: the lanes alone take it.
        applyCompute: async (wgsl, revision) => {
          const { lane, run } = freeApply.source(wgsl, revision);
          const r = d.acquireDevice
            ? appliedWithoutEngine(revision)
            : await applyComputeEngine(engine, lane, revision);
          if (r.status === 'applied') goLiveFreeEffect(freeEffect, revision, run);
          return r;
        },
        supersede: (revision) => supersedeEngine(engine, 'compute', revision),
        // VX1c: not for a rebuild after an effect edit: its answer has the errors, and an error of
        // the function's own text stays shown in its editor
        onDiagnostics: (list) => {
          if (!freeEffect.rebuilding) emitDiagnostics(FREE_PARTICLES_FUNCTION_ID, list);
        },
        sketchPath: SKETCH,
        displayPath: SKETCH_PATH,
        metrics: createApplyMetrics(
          256,
          import.meta.env['VITE_APPLY_METRICS'] === '1' ? (line) => console.info(line) : null,
        ),
      })
    : null;
  // FX-FP: a change of the effect document rebuilds the lane (the running acceleration text on it)
  const rebuildFree = controller
    ? (def: EffectDef, modules: CustomModules) =>
        rebuildFreeEffect(freeEffect, def, modules, {
          text: () => ctx.applied.get(FREE_PARTICLES_FUNCTION_ID) ?? null,
          apply: (text) => {
            const applying = controller.apply(text); // sends its compile at once
            readingFreeEffect = false;
            return applying;
          },
        })
    : null;
  setFreeEffectRebuilder(rebuildFree);
  if (controller?.metrics)
    subscribeApplyMetrics(controller?.metrics, () =>
      endpoint.emit({ type: 'apply.metrics', samples: samplesApplyMetrics(controller.metrics) }),
    );

  // --- editable functions (engine-side dispatch; ids from app-functions.ts) ------------------
  type Applied = Pick<ApplyOutcome, 'revision' | 'status' | 'diagnostics'>;
  const appliers = new Map<string, (text: string) => Promise<Applied | null>>();
  appliers.set(FREE_PARTICLES_FUNCTION_ID, async (text) =>
    controller
      ? applyFreeFunction(freeEffect, async () => {
          const o = await controller.apply(text);
          // known before a waiting rebuild of the effect takes the text
          if (o.status === 'applied') ctx.applied.set(FREE_PARTICLES_FUNCTION_ID, text);
          return o;
        })
      : null,
  );
  appliers.set(FIELD_FUNCTION_ID, (text) => applyFieldUpdate(text));

  // T416: one slot per SDF map file the scene references (function ids `sdf.<name>`); files are
  // found on scene changes and auto-loaded once the start restore is done (host/sdf-maps.ts)
  // M4S: a file's own diagnostics and those of its compiles in SDF pairs are one list per function
  const fileDiagnostics = createMergedDiagnostics(emitDiagnostics);
  const slotDeps: FileSlotsDeps | null = compile
    ? {
        device: () => deviceRenderHost(d.host),
        acquire: () => acquireDeviceRenderHost(d.host),
        compile,
        onDiagnostics: (id, list) => setDiagnosticsOf(fileDiagnostics, '', id, list),
        sketch: d.sketch,
        ready: () => restored,
        // R411 (review 4b F3): a source the crash-loop breaker skipped is not auto-loaded from
        // its file either (the file normally holds the same text): the user applies it again
        hasSource: (id) =>
          ctx.applied.has(id) || ctx.userApplied.has(id) || ctx.restore.skipped.includes(id),
        skipped: (id) => ctx.restore.skipped.includes(id),
        appliedText: (id) => ctx.applied.get(id),
        onAutoApplied: (id, text) => {
          ctx.applied.set(id, text);
          void saveLastGood();
        },
        // R413 (R411 residual): an auto-loaded file was never in last-good, so the start restore's
        // marker did not cover it: the same marker around its apply, with its text in the file, so
        // a start after a crash / GPU hang skips it (`restore.skipped`, `hasSource` above)
        guardAutoApply: async (id, text, run) => {
          const mine = !ctx.applied.has(id) && !ctx.userApplied.has(id);
          if (mine) ctx.applied.set(id, text);
          ctx.autoGuard.running++;
          ctx.autoGuard.baseFrame = null;
          try {
            await saveLastGood();
            const status = await run();
            if (
              status !== 'applied' &&
              mine &&
              !ctx.userApplied.has(id) &&
              ctx.applied.get(id) === text
            )
              ctx.applied.delete(id);
            return status;
          } finally {
            ctx.autoGuard.running--;
            ctx.autoGuard.baseFrame = statsRenderHost(d.host).rendered;
            void saveLastGood();
          }
        },
      }
    : null;
  /** The slot of `id` was given up: nothing of it goes to last-good or into an export any more. */
  const forgetSource = (id: string) => {
    ctx.applied.delete(id);
    ctx.userApplied.delete(id);
  };
  const sdfMaps = slotDeps
    ? createSdfMaps({
        ...slotDeps,
        onReleased: (id) => {
          forgetSource(id);
          setDiagnosticsOf(fileDiagnostics, '', id, []);
        },
      })
    : null;
  /** Live params that went with their project file. */
  const forgetParams = (ids: readonly string[]) => {
    for (const id of ids) delete ctx.paramState[id];
  };
  // M2b: the material files the scene's meshes name, and one pipeline per GLSL file those name
  // (function ids `material.<name>`). The file on disk wins over the restored last-good text, which
  // stays when the file's does not compile.
  let materialsNow: MaterialsReport = { files: [], materials: [], project: [] };
  const emitMaterials = () => endpoint.emit({ type: 'material.files', ...materialsNow });
  const materials = slotDeps
    ? createMaterials({
        ...slotDeps,
        textures: d.textures,
        hasSource: (id) => ctx.userApplied.has(id) || ctx.restore.skipped.includes(id),
        onReleased: forgetSource,
        onChange: (now) => {
          materialsNow = now;
          emitMaterials();
        },
        params: d.host.post,
        onParamsGone: forgetParams,
        pairs: {
          errors: (shader) => (sdfPairs ? sdfPairErrors(sdfPairs, shader) : []),
          pending: (shader) => sdfPairs !== null && pendingSdfPairs(sdfPairs, shader).length > 0,
        },
      })
    : null;
  // M4S: an SDF object whose material has a GLSL file: one pipeline per (map file, GLSL file),
  // built of the texts the two run now (host/sdf-material-pairs.ts)
  const sdfPairs: SdfPairs | null =
    slotDeps && sdfMaps && materials
      ? createSdfPairs({
          device: slotDeps.device,
          acquire: slotDeps.acquire,
          compile: slotDeps.compile,
          mapText: (map, device) =>
            pipelineSdfMaps(sdfMaps, map, device)
              ? ctx.applied.get(sdfMapFunctionId(map))
              : undefined,
          shaderText: (shader, device) =>
            materials.source.pipeline(shader, device)
              ? ctx.applied.get(materialFunctionId(shader))
              : undefined,
          reading: () => readsFirstMaterials(materials),
          onDiagnostics: (source, id, list) => {
            setDiagnosticsOf(fileDiagnostics, source, id, list);
            materials.dirty = true; // the report has the errors of the GLSL files
          },
          onReleased: ({ sketchPath, fragmentIds }) =>
            forgetCompiles(
              compileRecord,
              (t) => t.sketchPath === sketchPath && fragmentIds.includes(t.fragmentId),
            ),
        })
      : null;
  const unwatchMaterials = materials && watchMaterials(materials);
  // M2b-3: timelines and script writes ask the same materials as the mesh pass
  if (materials) appSceneRegistry.materials = materials.source;
  // F4R: the materials the meshes are drawn with: a script or a timeline may name one of its own
  const drawnMaterials = createDrawnMaterials();
  const usedMaterials = () => {
    scanMaterials();
    return drawnMaterials.ids.keys();
  };
  const scanMaterials = () => {
    if (materials && scanDrawnMaterials(drawnMaterials, scripts.view(ctx.sceneMirror)))
      syncMaterials(materials, drawnMaterials.ids.keys());
  };
  let slotsScanned = -1;
  // a host client (runs before every graph frame), not a graph pass: no view lists it
  addClientRenderHost(d.host, {
    order: -100,
    frame: () => {
      checkRestoreStable(); // R414: the start-restore marker, every host frame
      // R413: the SDF auto-load marker goes after a few good frames
      if (
        ctx.autoGuard.running === 0 &&
        ctx.autoGuard.baseFrame !== null &&
        statsRenderHost(d.host).rendered - ctx.autoGuard.baseFrame >= AUTO_LOAD_STABLE_FRAMES
      ) {
        ctx.autoGuard.baseFrame = null;
        void saveLastGood();
      }
      if (!sdfMaps || !materials) return;
      swapSdfMaps(sdfMaps);
      if (ctx.sceneMirror.revision !== slotsScanned) {
        slotsScanned = ctx.sceneMirror.revision;
        syncSdfMaps(sdfMaps, sdfMapFiles([ctx.sceneMirror.scene, ctx.sceneMirror.runtime]));
      }
      scanMaterials();
      frameMaterials(materials);
      if (sdfPairs) frameSdfPairs(sdfPairs, scripts.view(ctx.sceneMirror), materials.source);
    },
  });

  // G5P3: the passes of the project's `post/` folder (host/post-passes.ts); as with a material's
  // shader, the file on disk wins over the restored last-good text
  let postShaders: string[] = [];
  const emitPostShaders = () => endpoint.emit({ type: 'post.files', files: postShaders });
  const postPasses = slotDeps
    ? createPostPasses({
        ...slotDeps,
        hasSource: (id) => ctx.userApplied.has(id) || ctx.restore.skipped.includes(id),
        onReleased: forgetSource,
        onShaders: (files) => {
          postShaders = [...files];
          emitPostShaders();
        },
        params: d.host.post,
        graph: () => graphRenderHost(d.host),
        onParamsGone: forgetParams,
      })
    : null;
  const unwatchPost = postPasses && watchPostPasses(postPasses);
  // after the stage-3 view's tick (order 0): what the timeline wrote this frame counts this frame
  if (postPasses)
    addClientRenderHost(d.host, { order: 100, frame: () => framePostPasses(postPasses) });

  // T409: the post chain's user pipelines (grade slot, full fragment pass) live on the host
  const userPasses = compile
    ? createUserPassApply({
        host: d.host,
        compile,
        onDiagnostics: emitDiagnostics,
      })
    : null;
  if (userPasses) {
    for (const id of USER_PASS_FUNCTION_IDS)
      appliers.set(id, async (text) => (await userPasses.apply(id, text)) ?? null);
  }
  d.host.user.inputs.midi = () => ctx.midi;
  /**
   * The applier of a function id: the fixed ones, an SDF map file's (`sdf.<name>`, T416), a
   * material shader's (`material.<name>`, M2b), a post pass shader's (`post.<name>`, G5P3), or a
   * VFX custom module file's (`vfxModule.<name>`, G2a-2: the effect documents rebuild the lanes).
   */
  const applierOf = (id: string): ((text: string) => Promise<Applied | null>) | undefined =>
    appliers.get(id) ??
    (sdfMaps && sdfMapFileOf(id)
      ? async (text) => (await applySdfMaps(sdfMaps, id, text)) ?? null
      : materials && materialShaderFileOf(id) !== null
        ? async (text) => (await applyMaterial(materials, id, text)) ?? null
        : postPasses && postShaderFileOf(id) !== null
          ? async (text) => (await applyPostShader(postPasses, id, text)) ?? null
          : vfxModuleFileOf(id) !== null
            ? (text) => applyVfxModuleFunction(id, text)
            : undefined);

  // --- last-good persistence (T410): sources that went live + the param values ----------------
  // `applied` = the text of every function whose apply succeeded; `paramState` = the last known
  // value of every param (host post params + the stage-3 HUD params, kept while the view is closed).
  // `paramState` also holds the LUT path and the render preset (RESERVED_PARAM_IDS).
  let savedParams = '';
  let savedStage3Open = false;
  let lastSaveAt = -Infinity;
  /** Crash-loop breaker: the restored sources drew a run of frames, the marker goes. */
  const checkRestoreStable = (): void => {
    if (
      ctx.restore.state === 'restoring' &&
      ctx.restore.baseFrame !== null &&
      statsRenderHost(d.host).rendered - ctx.restore.baseFrame >= RESTORE_STABLE_FRAMES
    ) {
      ctx.restore.state = 'restored';
      void saveLastGood();
    }
  };
  // P401: the winning Post Process Volume authors the host post params (live values stay until
  // that field is edited); run after every mirror change. RV02: it reads the effective scene
  // (`scripts.view`: a script write to a volume's data counts) and also runs every host frame
  // after the scripts (a no-op while the view's revision is unchanged)
  const postSource = () => scripts.view(ctx.sceneMirror);
  // RB02: the live value a script write over a `{param}` field replaced comes back after Stop
  // TL18: a param the timeline holds answers its base (the live value under the timeline)
  const livePost = (id: string) =>
    (timelineParamBase(ctx.timelineParams, id) ?? d.host.post.values()[id]) as
      PostValue | undefined;
  const syncPost = (): void =>
    syncPostVolume(
      ctx.postVolume,
      postSource(),
      {
        set: (id, v) => void d.host.post.set(id, v as ParamValue),
        lut: (path) => void setLut(path),
        get: livePost,
      },
      appSceneRegistry,
      ctx.sceneMirror.scene,
    );
  // --- live values of the running app session (P403, decision 0015 Q83 / Q85) --------------------
  // P402 starts every output page from the scene's authored values; the live values (MIDI /
  // palette / Orbit moves) are kept in main's memory so an output page reopened while the app
  // keeps running (crash reload by main, Cmd+R) resumes them. A fresh app has none stored.
  const sessionSender = sessionApi
    ? createSessionSender(
        // RV02: a failed save is sent again on the next offer (the sender sees the rejection)
        (v) =>
          sessionApi.save(v).catch((e: unknown) => {
            console.warn('[engine] session save failed', e);
            throw e;
          }),
        () => Date.now(),
      )
    : null;
  const readParams = (): void => {
    for (const [id, v] of Object.entries(d.host.post.values()))
      ctx.paramState[id] = v as LastGoodParam;
    const view = ctx.runtime;
    if (view)
      for (const [id, v] of Object.entries(view.snapshot().params))
        // FU3: a second id (`vfx.free-particles.throttle`) is not saved: its param is, once
        if ((view.canonicalParamId?.(id) ?? id) === id) ctx.paramState[id] = v as LastGoodParam;
    // TL18: a param a timeline track holds is saved with its base, never the timeline's value
    timelineParamBases(ctx.timelineParams, ctx.paramState);
    liveFileValues(d.host.post, ctx.paramState); // after the bases: only what is not the file's
    ctx.paramState[LAST_GOOD_LUT_ID] = ctx.lut.path;
    ctx.paramState[LAST_GOOD_RESOLUTION_ID] = renderResolutionRenderHost(d.host);
    ctx.paramState[LAST_GOOD_DYNAMIC_RESOLUTION_ID] = dynamicResolutionRenderHost(d.host);
  };
  const saveLastGood = (): Promise<void> => {
    if (!lastGoodApi) return Promise.resolve();
    readParams();
    const doc: LastGood = {
      version: 1,
      sources: Object.fromEntries(ctx.applied),
      params: settingParams(ctx.paramState), // P402: settings only; live values start from the scene
      ...(ctx.restore.state === 'restoring' ||
      ctx.autoGuard.running > 0 ||
      ctx.autoGuard.baseFrame !== null
        ? { restoring: true as const }
        : {}),
      // P404: while playing the mirror holds the Play override: last-good keeps the authored scene
      // (RV02: never the override; unknown authored = the scene this page last saved, or none)
      ...(ctx.playing
        ? ctx.authoredMirror
          ? { scene: ctx.authoredMirror }
          : ctx.lastSavedScene
            ? { scene: ctx.lastSavedScene }
            : {}
        : ctx.sceneMirror.source !== 'none' && ctx.sceneMirror.name !== null
          ? { scene: { name: ctx.sceneMirror.name, scene: ctx.sceneMirror.scene } }
          : {}),
      // R413: a reopen the start restore is about to do counts as open (a save meanwhile keeps it)
      stage3Open: ctx.stage3Open || ctx.reopenPending,
    };
    savedParams = JSON.stringify(doc.params);
    if (doc.scene) ctx.lastSavedScene = doc.scene;
    ctx.savedSceneRevision = ctx.sceneMirror.revision;
    savedStage3Open = doc.stage3Open === true;
    lastSaveAt = Date.now();
    return lastGoodApi
      .save(doc)
      .catch((e: unknown) => console.warn('[engine] last-good save failed', e));
  };
  /** Param changes between applies (HUD, MIDI): read every tick, saved at most once a second. */
  const saveParamsIfChanged = (): void => {
    readParams();
    // P403: the live values go to main (coalesced to <= 4 Hz), but only once this page has
    // resumed the previous page's values (before, they are the page's defaults, not the show's)
    if (ctx.sessionLive) sessionSender?.offer(liveParams(ctx.paramState));
    if (!lastGoodApi || Date.now() - lastSaveAt < 1000) return;
    if (
      JSON.stringify(settingParams(ctx.paramState)) !== savedParams ||
      ctx.sceneMirror.revision !== ctx.savedSceneRevision ||
      (ctx.stage3Open || ctx.reopenPending) !== savedStage3Open
    )
      void saveLastGood();
  };

  /**
   * Put the previous page's live values back (not the editor's moves of this page, not settings).
   * Post params go straight in, the LUT through its loader, stage-3 values into the runtime or,
   * while the view is not open yet, into `paramState` (a new runtime takes them from there).
   * No scene op, no undo step: these are live values.
   */
  const applyLive = (saved: SessionValues): void => {
    // FU3: a session of before the free particles were lanes has `vfx.free-particles.*` only
    const owner = freeLaneOwner(sceneVfxInstances(ctx.sceneMirror));
    const fold = <T>(v: Record<string, T>) => foldFreeParams(v, owner, freeLaneRun().def);
    const values = fold(saved);
    const moved = fold(Object.fromEntries([...ctx.userParams].map((id) => [id, true])));
    for (const [id, v] of Object.entries(values)) {
      if (Object.hasOwn(moved, id) || id.startsWith('panic.')) continue;
      if (id === LAST_GOOD_LUT_ID) {
        if (typeof v === 'string' && v !== ctx.lut.path) void setLut(v);
        continue;
      }
      // M3a: only those in use at the first sync of this page
      if (materials && isMaterialLiveParam(id)) {
        if (resumeMaterialValue(materials, id, v as ParamValue)) ctx.paramState[id] = v;
        continue;
      }
      try {
        if (d.host.post.set(id, v as ParamValue)) continue;
      } catch (e) {
        console.warn(`[engine] session value ${id}: ${String(e)}`);
        continue;
      }
      if (ctx.runtime?.setParam(id, v as ParamValue)) continue;
      // G5P3: a post pass whose shader is still compiling takes it when it declares the param
      if (postPasses) savePostPassValue(postPasses, id, v as ParamValue);
      ctx.paramState[id] = v;
    }
  };
  /**
   * Resume once the previous values are loaded AND the scene's authored values are in place
   * (the first scene content: the last-good restore, else the editor's first snapshot; a scene
   * sync after the resume pushes only fields the scene changed, so it cannot undo it).
   */
  const tryResumeSession = (): void => {
    if (ctx.sessionResumed || ctx.sessionLoaded === null || !ctx.sceneStageDone) return;
    // RV02 (documented, decision 0015 P403): no scene yet (no last-good scene, no editor
    // snapshot) = nothing authored to resume on top of: the values wait, and nothing is saved
    // for this page until a scene arrives (a page that never gets one has no show to resume)
    if (ctx.sceneMirror.source === 'none') return;
    ctx.sessionResumed = true;
    applyLive(ctx.sessionLoaded);
    const n = Object.keys(ctx.sessionLoaded).length;
    if (n > 0) console.info(`[engine] session values resumed: ${n}`);
    ctx.sessionLive = true;
  };
  sessionApi
    ?.load()
    .catch(() => ({}))
    .then((raw) => {
      ctx.sessionLoaded = ctx.sessionDropped ? {} : cleanSessionValues(raw);
      tryResumeSession();
    });
  // a planned reload (Cmd+R) hands over the latest values first
  const g = globalThis as { addEventListener?: (t: string, cb: () => void) => void };
  g.addEventListener?.('pagehide', () => {
    if (!ctx.sessionLive) return;
    readParams();
    sessionSender?.offer(liveParams(ctx.paramState));
    sessionSender?.flush();
  });

  // --- scene document mirror (SC01): snapshots / op batches from the editor ---------------------
  // R413 (review 4b F5): one resync per gap. The batches already in flight behind a refused one
  // are refused too; they wait for the snapshot instead of each asking for another one.
  let resyncAsked = false;
  endpoint.onCommand('sceneDoc.snapshot', (snap) => {
    resyncAsked = false; // (a refused snapshot too: the next refused batch may ask again)
    // PB03: the editor opened another scene (a snapshot of a new name after the editor's own
    // one): the output starts it like the app starts, from its authored values (C403 restart:
    // time 0, particles re-seeded, live values dropped). The last-good restore before the
    // editor's first snapshot, a re-link or a resync of the same scene keep the live values.
    const before = ctx.sceneMirror.source === 'editor' ? ctx.sceneMirror.name : null;
    const sceneOk = snapshotSceneMirror(ctx.sceneMirror, snap);
    // RB3: the timeline files of a link / resync, in the same task as the scene part
    if (sceneSnapshotTimelineMirror(timeline.core, ctx.sceneMirror, snap) === 'resync') askResync();
    if (!sceneOk) console.warn('[engine] scene snapshot refused (does not validate)');
    else if (before !== null && ctx.sceneMirror.name !== before) {
      restart(`scene.open ${String(ctx.sceneMirror.name)}`);
      tryResumeSession();
      return;
    }
    syncPost();
    tryResumeSession();
  });
  const askResync = () => {
    if (resyncAsked) return;
    resyncAsked = true;
    endpoint.emit({ type: 'sceneDoc.resync', seq: ctx.sceneMirror.seq });
  };
  endpoint.onCommand('sceneDoc.ops', (msg) => {
    noteOpSceneTabOutput(sceneTab, msg.seq);
    const r = opsSceneMirror(ctx.sceneMirror, msg);
    ctx.runtime?.boostScene(); // RF02: show the edit on the next frame, not the next divisor tick
    syncPost();
    if (r === 'resync') askResync();
  });
  // TB3 (decision 0029 §3): the editor's timeline documents on the same seq series; an edited
  // asset rebinds its director at the next evaluating frame (the playhead is kept)
  endpoint.onCommand('timelineDoc.snapshot', (msg) => {
    if (snapshotTimelineMirror(timeline.core, ctx.sceneMirror, msg) === 'resync') askResync();
    ctx.runtime?.boostScene();
  });
  endpoint.onCommand('timelineDoc.ops', (msg) => {
    noteOpSceneTabOutput(sceneTab, msg.seq);
    const r = opsTimelineMirror(timeline.core, ctx.sceneMirror, msg);
    ctx.runtime?.boostScene();
    if (r === 'resync') askResync();
  });

  endpoint.handle('function.apply', async ({ id, text }): Promise<FunctionApplied> => {
    const apply = applierOf(id);
    if (!apply) throw new Error(`unknown function ${id}`);
    ctx.userApplied.add(id);
    const o = await apply(text);
    setTimeout(() => repeatDiagnosticsOf(fileDiagnostics, id)); // after the answer
    if (o?.status === 'applied') {
      ctx.applied.set(id, text);
      // the fix is live: passes disabled by a throw get another try (R401)
      resetFailedPassesRenderHost(d.host);
      void saveLastGood();
    }
    return o === null
      ? { id, revision: null, status: 'queued', diagnostics: null }
      : {
          id,
          revision: o.revision,
          status: o.status,
          diagnostics: o.diagnostics ? [...o.diagnostics] : null,
        };
  });
  // PB07 / F4R: what runs for a renamed file goes on running under its new function id
  endpoint.handle('function.rename', async ({ from, to }): Promise<{ moved: boolean }> => {
    const moved = await renameFileSlot(
      {
        families: slotFamilies(),
        applied: ctx.applied,
        userApplied: ctx.userApplied,
        // (the SDF maps' references were rewritten before this: the same port, in order)
        named: (slots, file) =>
          slots === sdfMaps
            ? sdfMapFiles([ctx.sceneMirror.scene, ctx.sceneMirror.runtime]).includes(file)
            : slots.referenced.has(file),
        apply: (id, text) => applierOf(id)?.(text),
      },
      from,
      to,
    );
    void saveLastGood();
    return { moved };
  });
  // G5R: a function in a file-backed slot counts for an export only while something names its file.
  // One whose file is gone too (renamed, deleted) is forgotten here: its source would be compiled
  // again at every start, and could never be saved
  const slotFamilies = (): FileSlots[] =>
    [sdfMaps, materials?.slots, postPasses?.slots].filter((x) => x != null);
  const forgetGoneSources = async (): Promise<void> => {
    let forgot = false;
    for (const slots of slotFamilies()) {
      const gone = await releaseGoneFileSlots(slots, ctx.applied.keys());
      if (gone.length === 0) continue;
      forgot = true;
      forgetCompiles(compileRecord, (t) => {
        const file = compiledFileOf(slots, t);
        return file !== null && gone.includes(file);
      });
    }
    if (forgot) void saveLastGood();
  };
  // by the function, not by the path: a fixed one (the grade) always counts, wherever its file is
  const inUse = (fileIn: (slots: FileSlots) => string | null): boolean =>
    slotFamilies().every((slots) => {
      const file = fileIn(slots);
      return file === null || slots.referenced.has(file);
    });
  // F6-3: the shader table of what the output runs now, and what keeps it from being exported
  endpoint.handle('export.shaders', async () => {
    await forgetGoneSources();
    // M4X: a file compiled as another variant before, or a pair nothing draws, is not shipped either
    const current = (t: CompileTarget) =>
      !(materials && isOldVariant(materials, t.fragmentId)) &&
      (!isSdfPairRequest(t.fragmentId) || (sdfPairs !== null && usesSdfPair(sdfPairs, t)));
    const { table, problems } = await shaderTableOf(
      compileRecord,
      (t) => inUse((slots) => compiledFileOf(slots, t)) && current(t),
      current,
    );
    const sketch = d.sketch;
    const notApplied = sketch
      ? await notAppliedProblems(
          ctx.applied,
          (name, file) => sketch.load(name, file),
          await sketch.functionFiles().catch(() => ({})),
          (id) => inUse((slots) => slots.family.fileOf(id)),
        )
      : [];
    const images = (materials ? unreadableImages(materials) : []).map(
      (x) => ({ type: 'image', ...x }) as const,
    );
    return { table, problems: [...problems, ...notApplied, ...images] };
  });
  // F6-8: the output's settings an export writes (resolution, default bodies, shipped effects)
  endpoint.handle('export.settings', async () =>
    exportSettingsOf(renderResolutionRenderHost(d.host), {
      stage3: ctx.runtime !== null,
      compiling: compileRecord.inFlight,
      storageBytes: d.host.storageBytes,
    }),
  );
  // RX1: the shaders the output runs are all compiled or failed (the export waits for it)
  endpoint.handle('export.ready', async () => ({
    stage3: ctx.runtime !== null,
    compiling: compileRecord.inFlight,
    pending: [
      ...(restoring ? ['the saved sources'] : []),
      ...(readingFreeEffect ? [`effect ${FREE_PARTICLES_EFFECT_ID}`] : []),
      ...[...(d.vfx?.docs?.queues.keys() ?? [])].map((name) => `an edit of effect ${name}`),
      ...(sdfMaps
        ? pendingSdfMaps(sdfMaps, sdfMapFiles([ctx.sceneMirror.scene, ctx.sceneMirror.runtime]))
        : []
      ).map((file) => `SDF map ${file}`),
      ...(materials ? pendingMaterials(materials, usedMaterials()) : []).map(
        (file) => `material file ${file}`,
      ),
      ...(sdfPairs ? pendingSdfPairs(sdfPairs) : []).map((pair) => `SDF map ${pair}`),
      ...(postPasses ? pendingPostPasses(postPasses) : []).map((file) => `post file ${file}`),
      ...(ctx.runtime?.pendingShaders() ?? []),
    ],
  }));
  endpoint.handle('compiler.restart', async () => {
    await compiler?.restart();
    return { ok: true };
  });
  // D401 Frame Debugger: one frame of the game view, snapshots moved in the reply's transfer list
  // the user functions each pass runs now (lanes / SDF maps / materials of the scene), by pass name
  const passFunctions = (): ((pass: string) => string[]) => {
    // G2a-2: the lanes run the custom module files their effects name
    const lanes = [
      ...vfxDocsModuleFiles(getVfxDocs()).map(vfxModuleFunctionId),
      ...(effectLaneIds(FREE_PARTICLES_EFFECT_ID).length > 0 ? [FREE_PARTICLES_FUNCTION_ID] : []),
    ];
    const sdfMaps = [
      ...sdfMapFiles([ctx.sceneMirror.scene, ctx.sceneMirror.runtime]).map(sdfMapFunctionId),
      ...(sdfPairs ? functionsOfSdfPairs(sdfPairs) : []),
    ];
    const shaders = materials ? materialFunctionsOf(materials, usedMaterials()) : [];
    const post = new Map(
      (postPasses ? statsPostPasses(postPasses).passes : []).flatMap((p) =>
        p.file ? [[p.id, postShaderFunctionId(p.file.shader)] as const] : [],
      ),
    );
    return (pass) => passUserFunctions(pass, { lanes, sdfMaps, materials: shaders, post });
  };
  endpoint.handle('frameDebugger.capture', async (req) => {
    const c = await captureFrameRenderHost(d.host, req, { functionsOf: passFunctions() });
    return withTransfer(c, captureTransferList(c));
  });
  // F3: built only here (no per-frame work; the panel asks while it is visible)
  endpoint.handle('graph.describe', () => {
    const j = describeGraphRenderHost(d.host, {
      functionsOf: passFunctions(),
      post: postPasses && statsPostPasses(postPasses),
    });
    return j && graphDescribeOf(j);
  });

  // --- MIDI mirror ---------------------------------------------------------------------------
  setMidiSourceEngine(engine, () => ctx.midi);
  const setSlots = (slots: ArrayLike<number>) => {
    for (let i = 0; i < MIDI_SLOTS; i++) ctx.midi[i] = slots[i] ?? 0;
    for (const l of [...ctx.midiListeners]) l(ctx.midi);
  };
  // T411: the output window's own Web MIDI input
  const midiIn = d.midi;
  const midiResets = new Set<() => void>();
  const midiState = (): MidiStateEvent => {
    const st = midiIn!.getState();
    return {
      status: st.status,
      devices: st.devices.map((x) => ({ id: x.id, name: x.name })),
      mapping: st.mapping.map((b) => (b ? { ...b } : null)),
      learning: st.learning,
      slots: Array.from(midiIn!.slots),
    };
  };
  const emitMidi = () => {
    if (midiIn) endpoint.emit({ type: 'midi.state', ...midiState() });
  };
  if (midiIn) {
    let midiTimer: ReturnType<typeof setTimeout> | null = null;
    midiIn.onMidiSlots((slots) => {
      setSlots(slots);
      midiTimer ??= setTimeout(() => {
        midiTimer = null;
        emitMidi();
      }, MIDI_STATE_MS);
    });
    // CF1: the module was turned off: the mirror is 0, no param moves
    midiIn.onSlotsReset((slots) => {
      for (let i = 0; i < MIDI_SLOTS; i++) ctx.midi[i] = slots[i] ?? 0;
      for (const l of [...midiResets]) l();
    });
    midiIn.subscribe(() => emitMidi());
    setSlots(midiIn.slots);
  }
  endpoint.onCommand('midi.learn', ({ slot }) => {
    if (slot === null) midiIn?.cancelLearn();
    else midiIn?.startLearn(slot);
  });
  endpoint.onCommand('midi.resetMapping', () => midiIn?.resetMapping());
  // SC03: the editor's debug keymap (a virtual device) -> the same path as a real device's message
  // RC01 (C-AZ-3 / C4): a malformed message is dropped (no throw); a message that cannot be
  // delivered (no MIDI input here, or a bad payload) is counted and logged at debug level, not lost silently
  let midiDropped = 0;
  const dropMidi = (why: string) => {
    midiDropped++;
    if (midiDropped === 1 || midiDropped % 100 === 0)
      console.debug(`[midi] virtual message dropped (${why}); ${midiDropped} dropped so far`);
  };
  endpoint.onCommand('midi.virtual', ({ data }) => {
    if (!isMidiMessage(data)) return dropMidi('malformed');
    if (!midiIn) return dropMidi('no MIDI input in this output');
    midiIn.receive(data);
  });

  // --- engine status + stage-1 surface -------------------------------------------------------
  endpoint.emit({ type: 'engine.status', status: getStatusEngine(engine) });
  subscribeEngine(engine, (status) => endpoint.emit({ type: 'engine.status', status }));
  const attachStage1 = (canvas: HTMLCanvasElement | null) => {
    if (!canvas) {
      stopEngine(engine);
      return;
    }
    // init() is idempotent for the same canvas; a new canvas is reconfigured on the same device.
    initEngine(engine, canvas).catch(() => {}); // failure is surfaced via status
    startEngine(engine);
  };

  // --- stage 3 -------------------------------------------------------------------------------
  // SB02 / SA03: project scripts + the component script runner (engine-service/scripts.ts)
  const scriptsFeature = createScripts(ctx, {
    host: d.host,
    api: d.scripts,
    setInterval: d.setInterval,
    midi: d.midi,
    scriptUrl: d.scriptUrl,
  });
  const { scripts, scriptProject } = scriptsFeature;
  // TL08: the main director's clock, the timeline layer, Edit Preview (engine-service/timeline.ts)
  // CA4: a timeline with audio runs on the page's AudioContext (engine-service/timeline-audio.ts)
  const timeline = createTimeline(ctx, {
    host: d.host,
    scripts,
    audio: createBrowserTimelineAudio(
      d.outputAudio,
      (message) => {
        console.warn(message);
        ctx.endpoint.emit({ type: 'script.warn', message });
      },
      d.audioUrl,
    ),
  });
  // CA3 (0037 §6.1): the runner calls the event handlers of the markers the evaluation passed
  scripts.setTimelineEvents(() => timelineCoreFired(timeline.core));
  // RV02: the Post Process Volume follows script writes (after the scripts, before the views)
  addClientRenderHost(d.host, { order: SCRIPT_CLIENT_ORDER + 10, frame: () => syncPost() });
  // R416 `particles.reset`: the free particles back to their spawn, every VFX lane respawned
  const particlesReset = createParticlesResetTrigger();
  const resetParticles = (from: string) => {
    const free = resetParticlesEngine(engine);
    ctx.runtime?.resetParticles();
    console.info(
      `[engine] particles.reset (${from}): free particles ${free ? 're-seeded' : 'not running'}, VFX lanes ${ctx.runtime ? 'respawn' : 'closed'}`,
    );
  };
  // C403 `scene.restart` (decision 0015 Q97): the output from the app-start state. Shader time 0
  // (the host clock), every particle system re-seeded (R416), the live values back to the scene's
  // authored values / declared defaults (P402's start rule: host post params reset, then the
  // winning Post Process Volume pushed again from scratch, the grade LUT the volume's or none;
  // the stage-3 view's own params as it was created; closed-view values dropped), the cameras'
  // runtime state forgotten and the P403 session store emptied. The editor clears its runtime
  // layer on `scene.restarted` (it owns that layer). Settings (`render.resolution`, the stage-3
  // open state, monitors, Scene view settings), the panic mode, the MIDI mapping, the applied
  // sources and the scene mirror (edits in memory) are untouched; nothing is reloaded from disk
  // and no GPU object is rebuilt (the next frame is an ordinary frame).
  const sceneRestart = createSceneRestartTrigger();
  const restart = (from: string) => {
    const t0 = performance.now();
    restartClockRenderHost(d.host);
    scripts.restart(); // SA03: every instance torn down, ctx.random back to its seed
    timeline.restart(); // TL08: the director's clock back to 0 (0028 §6)
    resetParticles('restart');
    for (const set of d.host.post.sets) resetParams(set);
    // back to the values of their files
    if (postPasses) restartPostPasses(postPasses);
    if (materials) restartMaterials(materials);
    ctx.runtime?.restart();
    for (const id of Object.keys(ctx.paramState))
      if (!LAST_GOOD_SETTING_PARAM_IDS.has(id) && !RESERVED_PARAM_IDS.has(id))
        delete ctx.paramState[id];
    for (const id of [...ctx.userParams])
      if (!LAST_GOOD_SETTING_PARAM_IDS.has(id)) ctx.userParams.delete(id);
    // the volume pushes as at a start (only what differs from the defaults just restored)
    ctx.postVolume = createPostVolumeOutput();
    let lutPushed = false;
    syncPostVolume(
      ctx.postVolume,
      postSource(),
      {
        set: (id, v) => void d.host.post.set(id, v as ParamValue),
        lut: (path) => {
          lutPushed = true;
          void setLut(path);
        },
        get: livePost,
      },
      appSceneRegistry,
      ctx.sceneMirror.scene,
    );
    if (!lutPushed && ctx.lut.path !== '') void setLut('');
    // P403: the previous values are gone (a reload after a restart starts from these)
    if (!ctx.sessionResumed) ctx.sessionDropped = true;
    if (ctx.sessionLoaded !== null && !ctx.sessionResumed) ctx.sessionLoaded = {};
    sessionSender?.clear();
    console.info(
      `[engine] scene.restart (${from}): the output restarted from the app-start state (${(performance.now() - t0).toFixed(1)} ms)`,
    );
    endpoint.emit({ type: 'scene.restarted' });
  };
  const playTriggers = createPlayTriggers();
  const cameraTriggers = createCameraTriggers();
  // P404 / RV02: Play state from the editor, Play requests to it (engine-service/play.ts)
  const { requestPlay } = createPlay(ctx, {
    scripts,
    scriptProject,
    restart,
    followPlaying: () => timeline.followPlaying(),
  });
  const MONITOR_SURFACE: Record<MonitorName, SurfaceName> = {
    game: 'gameMonitor',
  };
  // SC08: the editor's Scene view tab (off-screen canvas + frame port), the scene view's only
  // surface (SM01 removed the scene monitor window)
  const sceneTab = createSceneTabOutput({
    ...d.sceneTab,
    // SV02a: a Scene view frame's editor parts come from the mirror it was rendered from
    // SA04b (decision 0023): from the EFFECTIVE scene (the pose the picture shows, no ghost); a
    // tool whose field a script writes is locked
    partsSource: () => ({
      doc: scripts.view(ctx.sceneMirror),
      registry: appSceneRegistry,
      playing: ctx.playing,
      scriptDriven: scripts.drivenFields(),
      timelineDriven: scripts.timelineDrivenFields(),
    }),
  });
  // TBR2 (0031 D16): the effective values are computed for the editor's selection. TBR3a: its own
  // message (`editor.selection`), so the inspector gets them without a Scene view tab; before the
  // first one, the Scene view state's
  let editorSelected: readonly string[] | null = null;
  endpoint.onCommand('editor.selection', ({ selected }) => {
    const ids = readSelectionIds(selected);
    if (!ids) {
      console.warn('[engine] editor.selection refused (malformed)');
      return;
    }
    editorSelected = ids;
  });
  const effectiveSelection = () =>
    pickSelection(editorSelected, sceneTab.parts.state?.selected ?? null);
  scripts.setSelectionSource(effectiveSelection);
  const syncScene = () => ctx.runtime?.setSceneSurfaces({ tab: sceneTab.surface });
  // GV01: set once the Game view tab output exists (below)
  let syncGameTab: () => void = () => {};
  const syncMonitors = () => {
    ctx.runtime?.setGameMonitor(canvasOutputSurfaces(d.surfaces, 'gameMonitor'));
    syncScene();
    syncGameTab();
  };
  // VI1c: the VFX entities when the view closed: a Throttle authored since wins over the kept one
  let closedVfx: VfxInstance[] | null = null;
  const vfxInstances = () => sceneVfxInstances(scripts.view(ctx.sceneMirror));
  const disposeStage3 = () => {
    if (!ctx.runtime) return;
    closedVfx = vfxInstances();
    const runtime = ctx.runtime;
    ctx.runtime = null;
    runtime.dispose();
  };
  const syncStage3 = () => {
    const canvas = canvasOutputSurfaces(d.surfaces, 'stage3');
    if (ctx.stage3Open && canvas && !ctx.runtime) {
      const deps: Stage3RuntimeDeps = {
        canvas,
        host: d.host,
        engine,
        compile,
        sketch: d.sketch,
        capture: d.capture,
        midiSlots: () => ctx.midi,
        onMidiSlots: (cb) => {
          ctx.midiListeners.add(cb);
          return () => void ctx.midiListeners.delete(cb);
        },
        midiTargets:
          d.midiTargets &&
          targetsWithReset(d.midiTargets, (cb) => {
            midiResets.add(cb);
            return () => void midiResets.delete(cb);
          }),
        onDiagnostics: emitDiagnostics,
        sceneSettings: () => ctx.sceneSettings,
        // SC02: the stage-3 views render the mirror's entities; SA04: with the scripts' override
        // patch applied (the effective scene, its own revision: no op crosses the port)
        scene: () => scripts.view(ctx.sceneMirror),
        // SA04b: the patch rides on each Scene view tab frame (the editor lays its hit-tests out
        // on the effective pose of the picture it shows)
        // TBR2: a snapshot (one copy per patch change, not one per frame)
        sceneOverrides: () => scripts.framePatch(),
        // TBR2 (0031 D16): the selection's timeline-held fields as rendered, stamped with the ticks
        sceneEffective: () => scripts.effectiveValues(),
        sceneInputs: () => ctx.sceneInputs,
        materials: materials?.source,
        // T416: the applied map(p) pipeline of each SDF map file
        sdfPipeline: (file, dev) => (sdfMaps ? pipelineSdfMaps(sdfMaps, file, dev) : null),
        sdfPairs: sdfPairs?.source,
        // R416: the `particles.reset` MIDI target resolves in the view's registry too
        particlesReset: particlesReset.set,
        // C403: `scene.restart` too
        sceneRestart: sceneRestart.set,
        // P404: `play.*` triggers too
        playTriggers: playTriggers.set,
        // RV04: `camera.switch.*` triggers too
        cameraTriggers: cameraTriggers.set,
      };
      try {
        ctx.runtime = createStage3Runtime(deps);
      } catch (e) {
        // stage 1 goes on; opening the view again tries again
        console.error('[engine] the stage-3 view could not be opened', e);
        return;
      }
      if (closedVfx)
        for (const id of staleThrottleIds(closedVfx, vfxInstances())) delete ctx.paramState[id];
      // A new runtime starts from its defaults: bring back the saved / last known values.
      // Not the post params: the host has them, and these are of the last HUD tick (the volume or a
      // file may have changed since).
      const hostPost = d.host.post.values();
      for (const [id, v] of Object.entries(ctx.paramState)) {
        if (Object.hasOwn(hostPost, id) || RESERVED_PARAM_IDS.has(id)) continue;
        if (!isFileParamId(id)) ctx.runtime.setParam(id, v as ParamValue);
      }
      syncMonitors();
    } else if (ctx.runtime && (!ctx.stage3Open || !canvas)) {
      readParams(); // the view's params as they are now, not as of the last HUD tick
      disposeStage3();
    }
  };
  const setStage3Open = (open: boolean) => {
    if (open === ctx.stage3Open) return;
    ctx.stage3Open = open;
    // S1H: closing, the runtime goes BEFORE the event that unmounts its canvas: stage 1 draws again
    // from the next host frame, and no paint can show its canvas earlier (rAF runs before paint)
    syncStage3();
    // the monitors show views of the stage-3 runtime: they close with it (R401)
    if (!open) for (const m of [...ctx.monitors.keys()]) closeMonitor(m, true);
    endpoint.emit({ type: 'stage3.open', open });
    // R413: monitor windows asked for while it was closed
    if (open)
      for (const m of [...ctx.pendingMonitors]) {
        ctx.pendingMonitors.delete(m);
        setMonitorOpen(m, true);
      }
    // R413 (review 4b F1): a restart comes back with the view as it is now
    if (ctx.lastGoodRead) void saveLastGood();
  };
  endpoint.emit({ type: 'stage3.open', open: ctx.stage3Open });
  endpoint.onCommand('stage3.setOpen', ({ open }) => {
    ctx.userStage3 = true;
    ctx.reopenPending = false;
    setStage3Open(open);
  });
  endpoint.onCommand('stage3.input', ({ input }) => ctx.runtime?.input(input));
  endpoint.onCommand('stage3.orientationMode', ({ mode }) => ctx.runtime?.setOrientationMode(mode));
  endpoint.onCommand('field.action', ({ action }) => ctx.runtime?.fieldAction(action));
  endpoint.onCommand('free.reanchor', () => ctx.runtime?.reanchorFree());
  endpoint.onCommand('particles.reset', () => resetParticles('command'));
  // P404: Restart = Stop + Play, owned by the editor's Play state (a local restart without one)
  endpoint.onCommand('scene.restart', () => requestPlay('restart', 'command'));
  // param.set, grade.lut, render.resolution (engine-service/params.ts)
  const { setLut } = createParams(ctx, {
    host: d.host,
    sketch: d.sketch,
    keepEarly: (id, v) =>
      materials !== null && isMaterialLiveParam(id) && keepEarlyMaterialValue(materials, id, v),
  });

  subscribeOutputSurfaces(d.surfaces, (name, canvas) => {
    if (name === 'stage1') attachStage1(canvas);
    else if (name === 'gameMonitor') ctx.runtime?.setGameMonitor(canvas);
    else syncStage3();
  });
  const s1 = canvasOutputSurfaces(d.surfaces, 'stage1');
  if (s1) attachStage1(s1);
  syncStage3();

  // --- device recovery (T410): the Engine restores itself (order -10); the stage-3 runtime has no
  // state worth migrating (sources live in active-layer / active-field, which hand a new layer /
  // pass the last good text where the newest failed; params in `paramState`), so it is closed and
  // opened again on the new device -------------------------------------------------------------
  onDeviceRestoredRenderHost(d.host, () => {
    readParams(); // (the HUD tick may be up to 250 ms behind the loss)
    // RV02: snapshots taken on the lost device may never settle: the Scene / Game view streams
    // start over on the new one (nothing in flight; a late bitmap is closed)
    resetFrameSender(sceneTab.sender);
    resetFrameSender(gameTab.sender);
    disposeStage3();
    syncStage3();
    // T409: the user pipelines belonged to the lost device; build them again from the last-good
    // sources. Not awaited: an apply resolves at a frame boundary and the loop restarts after
    // the restore handlers (the passes draw their defaults until the swap).
    for (const id of USER_PASS_FUNCTION_IDS) {
      const text = ctx.applied.get(id);
      if (text !== undefined) void applierOf(id)?.(text).catch(() => null);
    }
    // G5R: the files' slots by themselves: an edit that arrived during the loss wins over them
    for (const slots of slotFamilies()) restoreFileSlots(slots);
  });

  // --- panic action (T410): works with the editor / stage-3 view in any state --------------------
  endpoint.onCommand('panic.toggle', ({ mode }) => d.host.panic.toggle(mode));
  endpoint.onCommand('panic.set', ({ mode }) => {
    if (isPanicMode(mode)) d.host.panic.setMode(mode);
    else console.warn(`[engine] panic.set: unknown mode ${String(mode)}`);
  });
  // MIDI -> `panic.mode` (only that target: the stage-3 view binds the rest, and only while open)
  const panicRegistry = createParamRegistry();
  registerParamSet(panicRegistry, d.host.panic.set);
  // R416: MIDI -> `particles.reset` (a trigger, host/particles-reset.ts), same registry
  registerParamSet(panicRegistry, particlesReset.set);
  // C403: MIDI -> `scene.restart` (a trigger, host/scene-restart.ts), same registry
  registerParamSet(panicRegistry, sceneRestart.set);
  // P404: MIDI -> `play.*` (triggers, host/play-triggers.ts), same registry
  registerParamSet(panicRegistry, playTriggers.set);
  // RV04: MIDI -> `camera.switch.*` (triggers, host/camera-triggers.ts), same registry
  registerParamSet(panicRegistry, cameraTriggers.set);
  const panicTargets = () =>
    serviceMidiTargets(d.midiTargets?.get().targets ?? DEFAULT_MIDI_TARGETS);
  const panicBindings = createControlBindings(panicRegistry, panicTargets(), ctx.midi);
  /** The trigger edges since the last poll (MIDI after its slots, F5-3b the remote per press). */
  const pollTriggers = (from: string) => {
    if (pollParticlesResetTrigger(particlesReset)) resetParticles(from);
    if (pollSceneRestartTrigger(sceneRestart)) requestPlay('restart', from);
    for (const a of pollPlayTriggers(playTriggers)) requestPlay(a, from);
    // RV04: the editor owns the scene (Live is a scene edit): hand the step over
    for (const action of pollCameraTriggers(cameraTriggers)) {
      if (ctx.editorLinked) endpoint.emit({ type: 'camera.request', action });
      else console.warn(`[engine] camera.${action} (${from}): no editor linked, ignored`);
    }
  };
  ctx.midiListeners.add((slots) => {
    applyControlSlots(panicBindings, slots);
    pollTriggers('MIDI');
  });
  const dropTriggerEdges = () => {
    pollParticlesResetTrigger(particlesReset);
    pollSceneRestartTrigger(sceneRestart);
    pollPlayTriggers(playTriggers);
    pollCameraTriggers(cameraTriggers);
  };
  // VM1: other targets: no param moves until its slot does, and no trigger fires from it
  d.midiTargets?.subscribe(() => {
    if (retargetServiceSlots(panicBindings, panicTargets(), ctx.midi)) dropTriggerEdges();
  });
  midiResets.add(() => {
    resetServiceSlots(panicBindings, ctx.midi);
    dropTriggerEdges();
  });

  /**
   * The params outside writers resolve against, in lookup order: the host post, the stage-3 view
   * (while open), the trigger / panic registry (F5-3b remote, F5-8 `params.*`).
   */
  const paramRegistries = (): ParamRegistry[] => {
    const view = ctx.runtime?.paramRegistry;
    return view
      ? [d.host.post.registry, view, panicRegistry]
      : [d.host.post.registry, panicRegistry];
  };

  // --- iPhone remote (F5-3b): params of the host post, the stage-3 view (while open) and the
  // trigger / panic registry; the same trigger poll as MIDI --------------------------------------
  const remote = d.remote
    ? createRemote({
        hub: d.remote.hub,
        layout: d.remote.layout,
        resolve: (id) => {
          for (const r of paramRegistries()) {
            const hit = resolveParam(r, id);
            if (hit) return hit;
          }
          return null;
        },
        poll: () => pollTriggers('remote'),
        timeline: d.remote.timeline,
        warn: (line) => console.warn(line),
        onChange: () => remoteFeed?.changed(),
      })
    : null;
  // F5-7: `remote.state` to the editor (the Remote panel / header chip): on a chip-relevant change,
  // and at 2 Hz only while the panel watches and the remote is open (engine-service/remote-status.ts)
  const remoteFeed = remote
    ? createRemoteStatusFeed({
        status: () => remote.status(),
        emit: (st) => endpoint.emit({ type: 'remote.state', ...st }),
        clock: {
          setInterval: (cb, ms) => setInterval(cb, ms),
          clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
        },
      })
    : null;
  endpoint.onCommand('remote.watch', ({ on }) => remoteFeed?.watch(on));

  // --- VFX stack panel (G3-1b): the vfx API over the port, change notices, the number drag ---
  const vfx = d.vfx;
  endpoint.handle('vfx.call', ({ method, params }) =>
    vfx
      ? vfx.call(method, params)
      : { ok: false, error: { code: 'noOutput', message: 'no effect documents in this window' } },
  );
  const vfxPreview = createVfxPreview();
  const vfxPreviewDeps = {
    lanesOf: effectLaneIds,
    overrides: laneOverridesParam,
    resolve: (id: string) => {
      const view = ctx.runtime?.paramRegistry;
      return view ? resolveParam(view, id) : null;
    },
  };
  // G3-7: the live values of an effect's params per lane (the editor asks at 2 Hz while shown)
  endpoint.handle('vfx.live', ({ name }) =>
    vfxLiveValues(
      {
        lanesOf: effectLaneIds,
        paramSet: (ns) => {
          const view = ctx.runtime?.paramRegistry;
          return view ? getParamSet(view, ns) : undefined;
        },
      },
      name,
    ),
  );
  endpoint.onCommand('vfx.preview', (cmd) => void previewVfx(vfxPreview, vfxPreviewDeps, cmd));
  endpoint.onCommand(
    'vfx.previewEnd',
    (cmd) => void endVfxPreview(vfxPreview, vfxPreviewDeps, cmd.name, cmd.restore, cmd),
  );
  const unVfxDocs = vfx?.docs
    ? subscribeVfxDocs(vfx.docs, ({ name, rev }) => {
        endpoint.emit({ type: 'vfx.changed', name, rev });
      })
    : () => {};

  // --- monitor windows + scene view (T421) ---------------------------------------------------
  const emitMonitors = () =>
    endpoint.emit({
      type: 'monitor.state',
      open: { game: ctx.monitors.has('game') },
      scene: { ...ctx.sceneSettings },
    });
  const openMonitor = d.openMonitor ?? ((name, o) => openMonitorWindow(name, o));
  const closeMonitor = (m: MonitorName, closeWindow: boolean) => {
    const e = ctx.monitors.get(m);
    if (!e) return;
    ctx.monitors.delete(m);
    e.detach();
    if (closeWindow) e.win.close();
    emitMonitors();
  };
  const setMonitorOpen = (m: MonitorName, open: boolean) => {
    if (!open) {
      ctx.pendingMonitors.delete(m);
      return closeMonitor(m, true);
    }
    if (ctx.monitors.has(m)) return;
    if (!ctx.stage3Open) {
      // R401: the monitors are views of the stage-3 runtime; without it they would stay black.
      // R413 (review 4b F1): the request is kept and the window opens with the view.
      ctx.pendingMonitors.add(m);
      console.info(`[engine] monitor ${m}: opens with the stage-3 view`);
      emitMonitors(); // the editor's button goes back to the real (closed) state
      return;
    }
    const win = openMonitor(m, { onClosed: () => closeMonitor(m, false) });
    if (!win) {
      console.warn(`[engine] monitor ${m}: window.open refused`);
      return;
    }
    const unSurface = attachOutputSurfaces(d.surfaces, MONITOR_SURFACE[m], win.canvas);
    ctx.monitors.set(m, { win, detach: unSurface });
    emitMonitors();
  };
  emitMonitors();
  endpoint.onCommand('monitor.setOpen', ({ monitor, open }) => {
    // SM01: an editor from before the scene monitor's removal may still ask for `scene`: ignored
    if (!isMonitorName(monitor)) {
      console.warn(`[engine] monitor.setOpen: no monitor ${String(monitor)} (ignored)`);
      return;
    }
    setMonitorOpen(monitor, open === true);
  });
  endpoint.onCommand('scene.input', ({ input }) => {
    ctx.runtime?.sceneInput(input);
    ctx.sceneInputs++;
  });
  endpoint.onCommand('sceneTab.set', ({ open, width, height }) => {
    if (setSceneTabOutput(sceneTab, open, width, height)) syncScene();
  });
  // SV02a: the editor's Scene view state (selection, tool, handles, pilot, Gizmos)
  endpoint.onCommand('sceneView.state', ({ state }) => {
    if (!setStateSceneViewPartsOutput(sceneTab.parts, state)) {
      console.warn('[engine] sceneView.state refused (malformed)');
      return;
    }
    // SV02R: the state is the one source of Gizmos; the scene setting follows it at once
    const patch = gizmosSettingSceneViewPartsOutput(sceneTab.parts, ctx.sceneSettings);
    if (patch) {
      ctx.sceneSettings = mergeSceneSettings(ctx.sceneSettings, patch);
      ctx.runtime?.setSceneSettings(ctx.sceneSettings);
      emitMonitors();
    }
  });
  // P404 PIE: the Game view tab streams the picture the output renders anyway (stage 3 when open)
  // GV01: a Game view size of another aspect = a second Main Camera render while the tab is open
  const gameTab = createGameTabOutput(d.gameTab);
  syncGameTab = () => ctx.runtime?.setGameTabSurface(gameTab.surface);
  endpoint.onCommand('gameTab.set', ({ open, width, height }) => {
    if (setGameTabOutput(gameTab, open, width, height)) syncGameTab();
  });
  endpoint.onCommand('gameTab.preview', ({ render }) => {
    if (setPreviewGameTabOutput(gameTab, render)) syncGameTab();
  });
  onEveryGraphFrameRenderHost(d.host, () => {
    if (!gameTab.open) return;
    offerGameTabOutput(
      gameTab,
      ctx.runtime
        ? canvasOutputSurfaces(d.surfaces, 'stage3')
        : canvasOutputSurfaces(d.surfaces, 'stage1'),
    );
  });
  endpoint.onCommand('scene.settings', ({ settings }) => {
    ctx.sceneSettings = mergeSceneSettings(ctx.sceneSettings, settings);
    ctx.runtime?.setSceneSettings(ctx.sceneSettings);
    emitMonitors();
  });
  // The monitors' canvases die with this page: close their windows with it.
  globalThis.addEventListener?.('pagehide', () => {
    for (const m of [...ctx.monitors.keys()]) closeMonitor(m, true);
  });

  // --- dev: measure (measure builds only: it replaces the live stage-1 shader, R401) ----------
  let measured = false;
  if (d.devMeasure ?? MEASURE_COUNT > 0) {
    endpoint.onCommand('dev.measure', ({ count }) => {
      if (measured || !controller) return;
      if (!Number.isInteger(count) || count < 1 || count > MAX_MEASURE_COUNT) {
        console.warn(`[engine] dev.measure: bad count ${String(count)} (1..${MAX_MEASURE_COUNT})`);
        return;
      }
      measured = true;
      void runMeasure(
        {
          apply: (text) => controller.apply(text),
          frames: () => getStatsEngine(engine).frames,
          beginRun: (id) => beginRunApplyMetrics(controller.metrics, id),
          samples: (runId) => samplesApplyMetrics(controller.metrics, runId),
          meta: () => ({
            ...d.versions,
            particleCount: getStatsEngine(engine).particleCount,
          }),
        },
        count,
      );
    });
  }

  // --- capture debug view (a dev view in the output window; T411) ----------------------------
  endpoint.onCommand('captureDebug.toggle', () => {
    ctx.captureDebugOpen = !ctx.captureDebugOpen;
    endpoint.emit({ type: 'captureDebug.open', open: ctx.captureDebugOpen });
  });

  // --- SB02: project scripts: the first load (props schemas, diagnostics), then every save ------
  scriptsFeature.startProject();

  // --- connect snapshot (T411): a window that (re)connects gets the current state ---------------
  const emitSources = () =>
    endpoint.emit({
      type: 'sources.current',
      sources: editorSources(ctx.applied, ctx.userApplied),
    });
  endpoint.onConnect(() => {
    endpoint.emit({ type: 'engine.status', status: getStatusEngine(engine) });
    endpoint.emit({ type: 'stage3.open', open: ctx.stage3Open });
    emitMonitors();
    if (controller)
      endpoint.emit({ type: 'apply.metrics', samples: samplesApplyMetrics(controller.metrics) });
    emitMidi();
    remoteFeed?.snapshot(); // F5-7
    emitSources();
    emitMaterials();
    emitPostShaders();
    endpoint.emit({ type: 'captureDebug.open', open: ctx.captureDebugOpen });
    scripts.resendOverrides(); // SA04
    if (scriptProject) endpoint.emit({ type: 'scripts.state', ...scriptProject.state }); // SB02
  });

  // --- HUD tick ------------------------------------------------------------------------------
  const every = d.setInterval ?? ((cb, ms) => setInterval(cb, ms));
  every(() => {
    const s = getStatsEngine(engine);
    const held = timelineHeldParams(ctx.timelineParams);
    endpoint.emit({
      type: 'hud.tick',
      engine: {
        fps: s.fps,
        frames: s.frames,
        particleCount: s.particleCount,
        computeRevision: s.computeRevision,
        host: statsRenderHost(d.host),
        post: {
          ...d.host.post.values(),
          'grade.lut.path': ctx.lut.path,
          'grade.lut.error': ctx.lut.error,
        },
        ...(held.length > 0 ? { held } : {}),
        lastGood: { state: ctx.restore.state, skipped: [...ctx.restore.skipped] },
        reseeds: s.reseeds,
      },
      stage3: ctx.runtime?.snapshot() ?? null,
    });
    saveParamsIfChanged();
    checkRestoreStable();
  }, HUD_MS);

  // --- restore the last-good document at start (T410) -------------------------------------------
  // Params first (the post chain applies at once; stage-3 params wait in `paramState` for the
  // view; the LUT and the render preset too), then the sources through the normal apply path
  // (compile, RevisionGate, swap at a frame boundary). What the editor set meanwhile is newer and
  // stays (R401). Skipped in `npm run measure` runs: they time scripted applies on the defaults.
  // Crash-loop breaker (R401): the file carries `restoring: true` from just before the source
  // applies until RESTORE_STABLE_FRAMES frames were rendered after them; a start that still finds
  // it set (the previous restore crashed or hung the output) starts without the saved sources and
  // says so in `hud.tick` (`engine.lastGood`, FailureControl).
  // P402 (decision 0015 Q76): only the settings among the saved params come back (the render
  // resolution); live values (post / camera / Orbit / Lighting / ... and the grade LUT) start from
  // the scene's authored values, which `syncPost` pushed from the restored scene mirror. T419c:
  // dynamic resolution on / off is a setting too.
  const restoreParams = (params: LastGood['params']) => {
    for (const [id, v] of Object.entries(settingParams(params))) {
      if (ctx.userParams.has(id)) continue;
      if (id === LAST_GOOD_RESOLUTION_ID && isRenderResolutionPreset(v))
        setRenderResolutionRenderHost(d.host, v);
      if (id === LAST_GOOD_DYNAMIC_RESOLUTION_ID && typeof v === 'boolean')
        setDynamicResolutionRenderHost(d.host, v);
    }
  };
  const restored: Promise<void> =
    lastGoodApi && MEASURE_COUNT <= 0
      ? (async () => {
          const saved = parseLastGood(await lastGoodApi.load().catch(() => null));
          ctx.lastGoodRead = true;
          if (!saved) {
            ctx.sceneStageDone = true;
            tryResumeSession();
            return;
          }
          // the scene first: every save below writes the mirror's scene back
          if (saved.scene && restoreSceneMirror(ctx.sceneMirror, saved.scene)) {
            ctx.savedSceneRevision = ctx.sceneMirror.revision;
            // P401 / P402: the authored post values; the session's live values come after them
            syncPost();
          }
          ctx.sceneStageDone = true;
          tryResumeSession();
          restoreParams(saved.params);
          const sources = Object.entries(saved.sources).filter(([id]) => applierOf(id));
          // R413 (review 4b F1): the stage-3 view was open; reopened under the marker below (a
          // view the editor opened / closed meanwhile is the user's choice and stays)
          const reopen = saved.stage3Open === true && !ctx.userStage3 && !ctx.stage3Open;
          if (saved.restoring) {
            ctx.restore.state = 'skipped';
            ctx.restore.skipped = sources.map(([id]) => id);
            console.warn(
              `[engine] last-good: the previous start did not survive restoring its sources; started without them (${ctx.restore.skipped.join(', ')})${reopen ? '; the stage-3 view stays closed' : ''}`,
            );
            await saveLastGood(); // clears the marker (and drops the sources: they are not live)
            return;
          }
          for (const [id, v] of sources) if (!ctx.userApplied.has(id)) ctx.applied.set(id, v);
          if (sources.length === 0 && !reopen) return;
          ctx.reopenPending = reopen;
          if (!(await whenEngineReady(engine, 30_000))) {
            // R411 (review 4b F4): the restore never ran; SDF map / material texts that never went live must
            // not block their files' auto-load (the other texts stay for the next start)
            for (const [id, v] of sources)
              if (isFileSlotId(id) && !ctx.userApplied.has(id) && ctx.applied.get(id) === v)
                ctx.applied.delete(id);
            return;
          }
          ctx.restore.state = 'restoring';
          await saveLastGood(); // the marker is on disk before any saved code runs
          // the stage-3 view first (the restored material / SDF sources then draw in it)
          if (ctx.reopenPending && !ctx.userStage3) {
            ctx.reopenPending = false;
            setStage3Open(true);
          }
          ctx.reopenPending = false;
          for (const [id, text] of sources) {
            if (ctx.userApplied.has(id)) continue; // the editor applied this function meanwhile
            const apply = applierOf(id)!;
            const o = await apply(text).catch(() => null);
            const failed = o && o.status !== 'applied' && o.status !== 'stale';
            // only drop our own text (a user apply that went live meanwhile stays)
            if (failed && ctx.applied.get(id) === text) ctx.applied.delete(id);
          }
          ctx.restore.baseFrame = statsRenderHost(d.host).rendered;
          void saveLastGood(); // the sources that failed to restore are gone from the file too
          emitSources(); // the editor shows the running code, not only the file text
          console.info(
            `[engine] last-good restored: ${sources.length} sources, ${Object.keys(settingParams(saved.params)).length} settings`,
          );
        })()
      : Promise.resolve();

  // FX-FP: a project with its own (edited) `vfx/freeParticles.vfx.json` runs it once the start
  // restore is done (the restored acceleration text is applied again on it)
  const freeDocs = d.vfx?.docs ?? null;
  if (rebuildFree && freeDocs) {
    readingFreeEffect = true;
    void restored
      .then(() => loadProjectFreeEffect(freeDocs, rebuildFree))
      .catch((e: unknown) => console.warn(`[vfx] freeParticles: ${String(e)}`))
      .finally(() => (readingFreeEffect = false));
  }
  const restoreEnded = () => void (restoring = false);
  void restored.then(restoreEnded, restoreEnded);

  // F6-4: no stage-1 canvas on this page (the web player): the service asks for the device itself
  if (d.acquireDevice)
    acquireDeviceRenderHost(d.host).catch((e: unknown) =>
      console.warn(`[engine] no GPU device: ${String(e)}`),
    );

  return {
    controller,
    engine,
    userPasses,
    stage3: () => ctx.runtime,
    scene: ctx.sceneMirror,
    restored,
    linkSceneTab: (port) => {
      ctx.editorLinked = port !== null; // P404: a new editor link / none
      // RR3 (perf L5): a gone editor's selection is not computed for (a new link re-sends it)
      if (port === null) editorSelected = null;
      if (port !== null) ctx.editorLinks++;
      if (linkSceneTabOutput(sceneTab, port)) syncScene();
    },
    dispose: () => {
      remoteFeed?.dispose();
      remote?.dispose();
      unVfxDocs();
      unwatchMaterials?.();
      if (appSceneRegistry.materials === materials?.source) appSceneRegistry.materials = null;
      if (materials) disposeMaterials(materials);
      if (sdfPairs) disposeSdfPairs(sdfPairs);
      unwatchPost?.();
      if (postPasses) disposePostPasses(postPasses);
      setFreeEffectRebuilder(null);
      setFreeLaneRun(null);
      setModuleCompile(null);
      timeline.dispose();
      scriptsFeature.dispose();
    },
    timeline: {
      state: timeline.state,
      setPreview: timeline.setPreview,
      setTransport: timeline.setTransport,
      seek: timeline.seek,
      whenEvaluated: timeline.whenEvaluated,
      settled: timeline.settled,
    },
    playing: () => ctx.playing,
    remote: () => remote?.status() ?? null,
    apiParams: () => ({ registries: paramRegistries(), poll: () => pollTriggers('API') }),
    timelineFiles: () => timeline.core.files.values(),
    scripts: () => scripts.status(),
    scriptPatch: () => structuredClone(scripts.patch()),
    scriptsState: () => (scriptProject ? structuredClone(scriptProject.state) : null),
    liveScene: (m) => scripts.view(m).scene,
    linkGameTab: (port) => {
      if (linkGameTabOutput(gameTab, port)) syncGameTab();
    },
    gameTab: () => statsGameTabOutput(gameTab),
    sceneTab: () => statsSceneTabOutput(sceneTab),
    captureTap: (target, cb) => {
      if (target === 'scene') {
        const tap = (c: HTMLCanvasElement) => cb(c);
        sceneTab.taps.add(tap);
        return () => void sceneTab.taps.delete(tap);
      }
      return onEveryGraphFrameRenderHost(d.host, () =>
        cb(canvasOutputSurfaces(d.surfaces, ctx.runtime ? 'stage3' : 'stage1')),
      );
    },
    effectiveSelection,
    sceneViewState: () =>
      !sceneTab.open || !sceneTab.surface ? 'tabClosed' : ctx.runtime ? 'open' : 'stage3Closed',
    sdfMaps: () => (sdfMaps ? statsSdfMaps(sdfMaps) : null),
    sdfPairs: () => (sdfPairs ? statsSdfPairs(sdfPairs) : null),
    materials: () => (materials ? statsMaterials(materials) : null),
    materialsHandle: () => materials,
    postPasses: () => (postPasses ? statsPostPasses(postPasses) : null),
    postPassesHandle: () => postPasses,
  };
}
