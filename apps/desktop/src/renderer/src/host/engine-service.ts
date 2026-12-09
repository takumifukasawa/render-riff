/**
 * Engine side of the UI <-> engine protocol (T403, decision 0011 #2 / #3). Owns what the React
 * tree used to reach into directly: the stage-1 apply controller (compile -> Engine, RevisionGate),
 * the editable-function apply dispatch (stage 1 / VFX lanes / field), the compiler restart, the
 * MIDI slot mirror (+ param bindings), the stage-3 runtime (open state, input, params, HUD) and the
 * 4 Hz HUD tick. Everything arrives as protocol messages on `endpoint`; nothing here imports React.
 */
import { isMonitorName, type MonitorName } from '../../../shared/monitors';
import type { PreloadApi, SketchApi } from '../../../shared/preload-api';
import {
  cleanSessionValues,
  createSessionSender,
  liveParams,
  type SessionValues,
} from '../../../shared/session-values';
import {
  LAST_GOOD_LUT_ID,
  LAST_GOOD_RESOLUTION_ID,
  LAST_GOOD_SETTING_PARAM_IDS,
  parseLastGood,
  settingParams,
  type LastGood,
  type LastGoodParam,
} from '../../../shared/last-good';
import {
  type ParamDecl,
  type ParamValue,
  coerce,
  setParamAny,
  createParamRegistry,
  registerParamSet,
  createControlBindings,
  applyControlSlots,
  resetParams,
} from '@render-riff/params';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';
import { isPanicMode } from './panic';
import {
  createSceneMirror,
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
  SCENE_SURFACE_FUNCTION_ID,
  laneFunctionId,
  laneFunctions,
  sdfMapFileOf,
  sdfMapFunctionId,
} from '../editor/functions/app-functions';
import type { Engine } from '../engine/engine';
import { createUserFragment } from '@render-riff/render-graph/standard';
import { buildSurfacePipeline } from '../stage3/scene/mesh-pass';
import {
  iphoneInput,
  isSdfMapFile,
  moduleRegistry,
  setIphoneSource,
  setScriptWarnSink,
  sdfMapFiles,
  type OverridePatch,
  type PostValue,
  type Scene,
  type ScriptRunnerStatus,
} from '@render-riff/scene';
import { createScriptOutput, SCRIPT_CLIENT_ORDER } from './script-output';
import {
  createScriptProject,
  locateScriptProjectError,
  noteScriptsChanged,
  reloadScriptProject,
  scriptProjectLive,
  stopScriptProject,
} from './script-project';
import { SCRIPT_HEARTBEAT_MS, type ScriptLoadPurpose } from '../../../shared/script-safety';
import { createScriptLoader } from '../scripts/script-loader';
import {
  applySdfMaps,
  createSdfMaps,
  pipelineSdfMaps,
  releaseSdfMap,
  statsSdfMaps,
  swapSdfMaps,
  syncSdfMaps,
  type SdfMapsStats,
} from './sdf-maps';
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
import { isPlayRequest, isPlayTarget, type PlayRequest, type PlayTarget } from '../play/play-mode';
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
import { createStage3Runtime, STAGE3_AUTOSHOW, type Stage3Runtime } from '../stage3/stage3-runtime';
import { LIGHTING_PARAMS } from '../stage3/scene/lighting-params';
import { SHADOW_PARAMS } from '../stage3/scene/shadow-params';
import { SDF_PARAMS } from '../stage3/scene/sdf-params';
import { applyLaneUpdate } from '../stage3/vfx/active-layer';
import {
  createUserPassApply,
  loadGradeLut,
  type LutStatus,
  type UserPassApply,
} from './user-passes';
import {
  DEFAULT_SCENE_SETTINGS,
  mergeSceneSettings,
  type SceneViewSettings,
} from '../stage3/view/scene-view';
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
import { appSceneRegistry } from '../scene/app-registry';
import type {
  FunctionApplied,
  LastGoodRestoreState,
  MidiStateEvent,
  PlayLinkState,
  ScriptsStateEvent,
} from './protocol';
import { isMidiMessage, type MidiInput } from '../midi/midi-input';
import type { RenderHost } from './render-host';
import {
  acquireDeviceRenderHost,
  addClientRenderHost,
  deviceRenderHost,
  onDeviceRestoredRenderHost,
  renderResolutionRenderHost,
  resetFailedPassesRenderHost,
  onEveryGraphFrameRenderHost,
  restartClockRenderHost,
  setRenderResolutionRenderHost,
  statsRenderHost,
} from './render-host';
import { isRenderResolutionPreset } from './render-resolution';
import { createPostVolumeOutput, syncPostVolume } from './post-volume';
import type { OutputSurfaces, SurfaceName } from './surfaces';
import { canvasOutputSurfaces, subscribeOutputSurfaces, attachOutputSurfaces } from './surfaces';
import { withTransfer, type EngineEndpoint } from './transport';
import { captureFrameRenderHost, captureTransferList, passUserFunctions } from './frame-capture';

const SKETCH = 'default';
const SKETCH_PATH = `sketches/${SKETCH}/acceleration.glsl`;
const HUD_MS = 250;
const MIDI_SLOTS = 16;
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
  /** Last-good persistence (T410): absent = nothing is saved or restored. */
  lastGood?: PreloadApi['lastGood'] | undefined;
  /**
   * P403: the live param values of the running app session (kept in main's memory): sent while the
   * page runs, loaded back after an output-window-only reload. Absent = no resume.
   */
  sessionValues?: PreloadApi['sessionValues'] | undefined;
  /** SB02: the project scripts loader (absent = no project scripts: only the app's modules run). */
  scripts?: PreloadApi['scripts'] | undefined;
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
  | 'getState'
  | 'subscribe'
  | 'startLearn'
  | 'cancelLearn'
  | 'resetMapping'
  | 'receive'
>;

/** Functions applied through host user pipelines (T409 post, T414 surface). */
const USER_PASS_FUNCTION_IDS = [
  POST_GRADE_FUNCTION_ID,
  POST_FULLPASS_FUNCTION_ID,
  SCENE_SURFACE_FUNCTION_ID,
] as const;

/** T416: an SDF map file's function id (`sdf.<name>`). */
const isSdfMapId = (id: string): boolean => sdfMapFileOf(id) !== null;

/**
 * R413 (review 4b F1): stage-3 params the editor sets while the view is closed (the Inspector's
 * Lighting / Shadow / SDF sections): checked against their declaration, kept in `paramState` and
 * applied when the view opens (and saved in last-good meanwhile).
 */
const CLOSED_VIEW_PARAMS: ReadonlyMap<string, ParamDecl> = new Map(
  [LIGHTING_PARAMS, SHADOW_PARAMS, SDF_PARAMS].flatMap((schema) =>
    schema.params.map((p): [string, ParamDecl] => [`${schema.id}.${p.id}`, p]),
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
  /** P404: the Play state mirrored from the editor (false = Edit: behaviours paused). */
  playing(): boolean;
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

/**
 * RV02: the same Play request from the output side (its keys, MIDI) again within this window is
 * one request: two sources firing in the same moment (a key and a MIDI edge; Restart on both)
 * reach the editor once. Well under a deliberate second press.
 */
export const PLAY_REQUEST_DEDUPE_MS = 50;

export function startEngineService(d: EngineServiceDeps): EngineService {
  const { endpoint, engine } = d;
  const emitDiagnostics = (id: string, list: readonly EditorDiagnostic[]) =>
    endpoint.emit({ type: 'function.diagnostics', id, diagnostics: [...list] });

  // --- stage-1 apply controller ------------------------------------------------------------
  const compiler = d.compiler;
  const controller: ApplyController | null = compiler
    ? createApplyController({
        compile: (req) => compiler.compile(req),
        applyCompute: (wgsl, revision) => applyComputeEngine(engine, wgsl, revision),
        supersede: (revision) => supersedeEngine(engine, 'compute', revision),
        onDiagnostics: (list) => emitDiagnostics(FREE_PARTICLES_FUNCTION_ID, list),
        sketchPath: SKETCH,
        displayPath: SKETCH_PATH,
        metrics: createApplyMetrics(
          256,
          import.meta.env['VITE_APPLY_METRICS'] === '1' ? (line) => console.info(line) : null,
        ),
      })
    : null;
  if (controller?.metrics)
    subscribeApplyMetrics(controller?.metrics, () =>
      endpoint.emit({ type: 'apply.metrics', samples: samplesApplyMetrics(controller.metrics) }),
    );

  // --- editable functions (engine-side dispatch; ids from app-functions.ts) ------------------
  const appliers = new Map<string, (text: string) => Promise<ApplyOutcome | null>>();
  appliers.set(FREE_PARTICLES_FUNCTION_ID, async (text) =>
    controller ? controller.apply(text) : null,
  );
  for (const fn of laneFunctions()) {
    const laneId = fn.id.slice('vfx.'.length, -'.update'.length);
    if (laneFunctionId(laneId) !== fn.id) throw new Error(`unexpected lane function id ${fn.id}`);
    appliers.set(fn.id, (text) => applyLaneUpdate(laneId, text));
  }
  appliers.set(FIELD_FUNCTION_ID, (text) => applyFieldUpdate(text));

  // T414: the scene meshes' `surface()` slot: lives as long as the service (the stage-3 view
  // reads its current pipeline; the swap runs at every host frame boundary, so an apply
  // resolves while the stage-3 view is closed too)
  const surfaceSlot = createUserFragment({
    label: 'surface slot',
    device: () => deviceRenderHost(d.host),
    acquire: () => acquireDeviceRenderHost(d.host),
    build: buildSurfacePipeline,
  });
  // T416: one slot per SDF map file the scene references (function ids `sdf.<name>`); files are
  // found on scene changes and auto-loaded once the start restore is done (host/sdf-maps.ts)
  const sdfMaps = compiler
    ? createSdfMaps({
        device: () => deviceRenderHost(d.host),
        acquire: () => acquireDeviceRenderHost(d.host),
        compile: (req) => compiler.compile(req),
        onDiagnostics: emitDiagnostics,
        sketch: d.sketch,
        ready: () => restored,
        // R411 (review 4b F3): a source the crash-loop breaker skipped is not auto-loaded from
        // its file either (the file normally holds the same text): the user applies it again
        hasSource: (id) => applied.has(id) || userApplied.has(id) || restore.skipped.includes(id),
        onAutoApplied: (id, text) => {
          applied.set(id, text);
          void saveLastGood();
        },
        // R413 (R411 residual): an auto-loaded file was never in last-good, so the start restore's
        // marker did not cover it: the same marker around its apply, with its text in the file, so
        // a start after a crash / GPU hang skips it (`restore.skipped`, `hasSource` above)
        guardAutoApply: async (id, text, run) => {
          const mine = !applied.has(id) && !userApplied.has(id);
          if (mine) applied.set(id, text);
          autoGuard.running++;
          autoGuard.baseFrame = null;
          try {
            await saveLastGood();
            const status = await run();
            if (status !== 'applied' && mine && !userApplied.has(id) && applied.get(id) === text)
              applied.delete(id);
            return status;
          } finally {
            autoGuard.running--;
            autoGuard.baseFrame = statsRenderHost(d.host).rendered;
            void saveLastGood();
          }
        },
      })
    : null;
  let sdfScanned = -1;
  // a host client (runs before every graph frame), not a graph pass: no view lists it
  addClientRenderHost(d.host, {
    order: -100,
    frame: () => {
      surfaceSlot.swap();
      checkRestoreStable(); // R414: the start-restore marker, every host frame
      // R413: the SDF auto-load marker goes after a few good frames
      if (
        autoGuard.running === 0 &&
        autoGuard.baseFrame !== null &&
        statsRenderHost(d.host).rendered - autoGuard.baseFrame >= AUTO_LOAD_STABLE_FRAMES
      ) {
        autoGuard.baseFrame = null;
        void saveLastGood();
      }
      if (!sdfMaps) return;
      swapSdfMaps(sdfMaps);
      if (sceneMirror.revision !== sdfScanned) {
        sdfScanned = sceneMirror.revision;
        syncSdfMaps(sdfMaps, sdfMapFiles([sceneMirror.scene, sceneMirror.runtime]));
      }
    },
  });

  // T409: the post chain's user pipelines (grade slot, full fragment pass) live on the host
  const userPasses = compiler
    ? createUserPassApply({
        host: d.host,
        compile: (req) => compiler.compile(req),
        onDiagnostics: emitDiagnostics,
        surface: surfaceSlot,
      })
    : null;
  if (userPasses) {
    for (const id of USER_PASS_FUNCTION_IDS)
      appliers.set(id, async (text) => (await userPasses.apply(id, text)) ?? null);
  }
  d.host.user.inputs.midi = () => midi;
  /** The applier of a function id: the fixed ones, or an SDF map file's (`sdf.<name>`, T416). */
  const applierOf = (id: string): ((text: string) => Promise<ApplyOutcome | null>) | undefined =>
    appliers.get(id) ??
    (sdfMaps && sdfMapFileOf(id)
      ? async (text) => (await applySdfMaps(sdfMaps, id, text)) ?? null
      : undefined);

  // --- last-good persistence (T410): sources that went live + the param values ----------------
  // `applied` = the text of every function whose apply succeeded; `paramState` = the last known
  // value of every param (host post params + the stage-3 HUD params, kept while the view is closed).
  // `paramState` also holds the LUT path and the render preset (RESERVED_PARAM_IDS).
  const applied = new Map<string, string>();
  const paramState: Record<string, LastGoodParam> = {};
  /** Function ids / param ids the editor set this session (the start restore never overrides them). */
  const userApplied = new Set<string>();
  const userParams = new Set<string>();
  let lut: LutStatus = { path: '', error: '' };
  /** Start restore + crash-loop breaker state (R401; `hud.tick` `engine.lastGood`). */
  const restore: { state: LastGoodRestoreState; skipped: string[]; baseFrame: number | null } = {
    state: 'none',
    skipped: [],
    baseFrame: null,
  };
  let savedParams = '';
  let savedStage3Open = false;
  let lastSaveAt = -Infinity;
  /**
   * R413 (R411 residual): crash-loop marker around SDF map auto-loads (files never in last-good):
   * `running` applies in flight; `baseFrame` = host frame count when the last one ended (the
   * marker goes AUTO_LOAD_STABLE_FRAMES later).
   */
  const autoGuard: { running: number; baseFrame: number | null } = { running: 0, baseFrame: null };
  /** Crash-loop breaker: the restored sources drew a run of frames, the marker goes. */
  const checkRestoreStable = (): void => {
    if (
      restore.state === 'restoring' &&
      restore.baseFrame !== null &&
      statsRenderHost(d.host).rendered - restore.baseFrame >= RESTORE_STABLE_FRAMES
    ) {
      restore.state = 'restored';
      void saveLastGood();
    }
  };
  // SC01: the scene mirror (decision 0014 Q17: the editor owns the scene, this window renders the
  // last one it received); saved in last-good with the params, restored at start
  const sceneMirror = createSceneMirror();
  // P404 Play / Stop (decision 0015 Q110): the editor owns the state; the output runs in it.
  // Edit (the start) = behaviours paused. Play / Stop come with C403's restart (`play.set`).
  let playing = false;
  /** P404: an editor is linked (a Play request has somewhere to go). */
  let editorLinked = false;
  /** P404: the authored scene while playing (last-good keeps it, not the Play override). */
  let authoredMirror: { name: string; scene: Scene } | null = null;
  /** RV02: where the running world is shown (the editor says so; reported back on a new link). */
  let playTarget: PlayTarget | null = null;
  /** RV02: editor links this page has had (a second one = the editor reloaded / crashed). */
  let editorLinks = 0;
  /** RV02: the scene entry of this page's last last-good save (kept while the authored is unknown). */
  let lastSavedScene: { name: string; scene: Scene } | null = null;
  let savedSceneRevision = sceneMirror.revision;
  // P401: the winning Post Process Volume authors the host post params (live values stay until
  // that field is edited); run after every mirror change. RV02: it reads the effective scene
  // (`scripts.view`: a script write to a volume's data counts) and also runs every host frame
  // after the scripts (a no-op while the view's revision is unchanged)
  let postVolume = createPostVolumeOutput();
  const postSource = () => scripts.view(sceneMirror);
  // RB02: the live value a script write over a `{param}` field replaced comes back after Stop
  const livePost = (id: string) => d.host.post.values()[id] as PostValue | undefined;
  const syncPost = (): void =>
    syncPostVolume(
      postVolume,
      postSource(),
      {
        set: (id, v) => void d.host.post.set(id, v as ParamValue),
        lut: (path) => void setLut(path),
        get: livePost,
      },
      appSceneRegistry,
      sceneMirror.scene,
    );
  const lastGoodApi = d.lastGood;
  // --- live values of the running app session (P403, decision 0015 Q83 / Q85) --------------------
  // P402 starts every output page from the scene's authored values; the live values (MIDI /
  // palette / Orbit moves) are kept in main's memory so an output page reopened while the app
  // keeps running (crash reload by main, Cmd+R) resumes them. A fresh app has none stored.
  const sessionApi = MEASURE_COUNT > 0 ? undefined : d.sessionValues;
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
  /** The previous page's values (null: not loaded yet). */
  let sessionLoaded: SessionValues | null = sessionApi ? null : {};
  /** C403: a Restart before the resume: the previous page's values are not resumed. */
  let sessionDropped = false;
  /** The scene mirror has its first content (last-good restore) and syncPost ran for it. */
  let sceneStageDone = !lastGoodApi || MEASURE_COUNT > 0;
  let sessionResumed = false;
  /** Sends are open: this page resumed (or had nothing to resume). */
  let sessionLive = false;
  /**
   * R413: the saved last-good file was read (or there is none): from then on an open / close of
   * the stage-3 view is saved at once (before, a save could only drop what the file holds).
   */
  let lastGoodRead = !lastGoodApi || MEASURE_COUNT > 0;
  const readParams = (): void => {
    for (const [id, v] of Object.entries(d.host.post.values())) paramState[id] = v as LastGoodParam;
    const hud = runtime?.snapshot().params;
    if (hud) for (const [id, v] of Object.entries(hud)) paramState[id] = v as LastGoodParam;
    paramState[LAST_GOOD_LUT_ID] = lut.path;
    paramState[LAST_GOOD_RESOLUTION_ID] = renderResolutionRenderHost(d.host);
  };
  const saveLastGood = (): Promise<void> => {
    if (!lastGoodApi) return Promise.resolve();
    readParams();
    const doc: LastGood = {
      version: 1,
      sources: Object.fromEntries(applied),
      params: settingParams(paramState), // P402: settings only; live values start from the scene
      ...(restore.state === 'restoring' || autoGuard.running > 0 || autoGuard.baseFrame !== null
        ? { restoring: true as const }
        : {}),
      // P404: while playing the mirror holds the Play override: last-good keeps the authored scene
      // (RV02: never the override; unknown authored = the scene this page last saved, or none)
      ...(playing
        ? authoredMirror
          ? { scene: authoredMirror }
          : lastSavedScene
            ? { scene: lastSavedScene }
            : {}
        : sceneMirror.source !== 'none' && sceneMirror.name !== null
          ? { scene: { name: sceneMirror.name, scene: sceneMirror.scene } }
          : {}),
      // R413: a reopen the start restore is about to do counts as open (a save meanwhile keeps it)
      stage3Open: stage3Open || reopenPending,
    };
    savedParams = JSON.stringify(doc.params);
    if (doc.scene) lastSavedScene = doc.scene;
    savedSceneRevision = sceneMirror.revision;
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
    if (sessionLive) sessionSender?.offer(liveParams(paramState));
    if (!lastGoodApi || Date.now() - lastSaveAt < 1000) return;
    if (
      JSON.stringify(settingParams(paramState)) !== savedParams ||
      sceneMirror.revision !== savedSceneRevision ||
      (stage3Open || reopenPending) !== savedStage3Open
    )
      void saveLastGood();
  };

  /**
   * Put the previous page's live values back (not the editor's moves of this page, not settings).
   * Post params go straight in, the LUT through its loader, stage-3 values into the runtime or,
   * while the view is not open yet, into `paramState` (a new runtime takes them from there).
   * No scene op, no undo step: these are live values.
   */
  const applyLive = (values: SessionValues): void => {
    for (const [id, v] of Object.entries(values)) {
      if (userParams.has(id) || id.startsWith('panic.')) continue;
      if (id === LAST_GOOD_LUT_ID) {
        if (typeof v === 'string' && v !== lut.path) void setLut(v);
        continue;
      }
      try {
        if (d.host.post.set(id, v as ParamValue)) continue;
      } catch (e) {
        console.warn(`[engine] session value ${id}: ${String(e)}`);
        continue;
      }
      if (runtime?.setParam(id, v as ParamValue)) continue;
      paramState[id] = v;
    }
  };
  /**
   * Resume once the previous values are loaded AND the scene's authored values are in place
   * (the first scene content: the last-good restore, else the editor's first snapshot; a scene
   * sync after the resume pushes only fields the scene changed, so it cannot undo it).
   */
  const tryResumeSession = (): void => {
    if (sessionResumed || sessionLoaded === null || !sceneStageDone) return;
    // RV02 (documented, decision 0015 P403): no scene yet (no last-good scene, no editor
    // snapshot) = nothing authored to resume on top of: the values wait, and nothing is saved
    // for this page until a scene arrives (a page that never gets one has no show to resume)
    if (sceneMirror.source === 'none') return;
    sessionResumed = true;
    applyLive(sessionLoaded);
    const n = Object.keys(sessionLoaded).length;
    if (n > 0) console.info(`[engine] session values resumed: ${n}`);
    sessionLive = true;
  };
  sessionApi
    ?.load()
    .catch(() => ({}))
    .then((raw) => {
      sessionLoaded = sessionDropped ? {} : cleanSessionValues(raw);
      tryResumeSession();
    });
  // a planned reload (Cmd+R) hands over the latest values first
  const g = globalThis as { addEventListener?: (t: string, cb: () => void) => void };
  g.addEventListener?.('pagehide', () => {
    if (!sessionLive) return;
    readParams();
    sessionSender?.offer(liveParams(paramState));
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
    const before = sceneMirror.source === 'editor' ? sceneMirror.name : null;
    if (!snapshotSceneMirror(sceneMirror, snap))
      console.warn('[engine] scene snapshot refused (does not validate)');
    else if (before !== null && sceneMirror.name !== before) {
      restart(`scene.open ${String(sceneMirror.name)}`);
      tryResumeSession();
      return;
    }
    syncPost();
    tryResumeSession();
  });
  endpoint.onCommand('sceneDoc.ops', (msg) => {
    noteOpSceneTabOutput(sceneTab, msg.seq);
    const r = opsSceneMirror(sceneMirror, msg);
    runtime?.boostScene(); // RF02: show the edit on the next frame, not the next divisor tick
    syncPost();
    if (r !== 'resync' || resyncAsked) return;
    resyncAsked = true;
    endpoint.emit({ type: 'sceneDoc.resync', seq: sceneMirror.seq });
  });

  endpoint.handle('function.apply', async ({ id, text }): Promise<FunctionApplied> => {
    const apply = applierOf(id);
    if (!apply) throw new Error(`unknown function ${id}`);
    userApplied.add(id);
    const o = await apply(text);
    if (o?.status === 'applied') {
      applied.set(id, text);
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
  endpoint.handle('sdf.rename', async ({ from, to }): Promise<{ moved: boolean }> => {
    if (!sdfMaps || !isSdfMapFile(from) || !isSdfMapFile(to) || from === to)
      return { moved: false };
    // the scene's references were rewritten before this (the same port, in order); a file the
    // scene still uses keeps its slot (it would be re-created at the next scan anyway)
    if (sdfMapFiles([sceneMirror.scene, sceneMirror.runtime]).includes(from))
      return { moved: false };
    const fromId = sdfMapFunctionId(from);
    const toId = sdfMapFunctionId(to);
    const text = applied.get(fromId);
    releaseSdfMap(sdfMaps, from);
    applied.delete(fromId);
    userApplied.delete(fromId);
    emitDiagnostics(fromId, []);
    if (text !== undefined) {
      // what runs (applied, maybe never saved) is kept: the new file's own text is not loaded over it
      userApplied.add(toId);
      const o = await applySdfMaps(sdfMaps, toId, text);
      if (o?.status === 'applied') applied.set(toId, text);
    }
    void saveLastGood();
    return { moved: text !== undefined };
  });
  endpoint.handle('compiler.restart', async () => {
    await compiler?.restart();
    return { ok: true };
  });
  // D401 Frame Debugger: one frame of the game view, snapshots moved in the reply's transfer list
  endpoint.handle('frameDebugger.capture', async (req) => {
    const lanes = laneFunctions().map((f) => f.id);
    const sdfMaps = sdfMapFiles([sceneMirror.scene, sceneMirror.runtime]).map(sdfMapFunctionId);
    const c = await captureFrameRenderHost(d.host, req, {
      functionsOf: (pass) => passUserFunctions(pass, { lanes, sdfMaps }),
    });
    return withTransfer(c, captureTransferList(c));
  });

  // --- MIDI mirror ---------------------------------------------------------------------------
  const midi = new Float32Array(MIDI_SLOTS);
  const midiListeners = new Set<(s: Float32Array) => void>();
  setMidiSourceEngine(engine, () => midi);
  const setSlots = (slots: ArrayLike<number>) => {
    for (let i = 0; i < MIDI_SLOTS; i++) midi[i] = slots[i] ?? 0;
    for (const l of [...midiListeners]) l(midi);
  };
  // T411: the output window's own Web MIDI input
  const midiIn = d.midi;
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
  let stage3Open = d.stage3Open ?? STAGE3_AUTOSHOW;
  /** R413: the editor opened / closed the view this session (the start restore never overrides it). */
  let userStage3 = false;
  /** R413: the start restore will reopen the view (saved last-good `stage3Open`). */
  let reopenPending = false;
  /** R413: monitor windows asked for while the view was closed: opened with it. */
  const pendingMonitors = new Set<MonitorName>();
  const monitors = new Map<MonitorName, { win: MonitorWindow; detach: () => void }>();
  let runtime: Stage3Runtime | null = null;
  // SB02 (decision 0022 E): the project's scripts/** loaded into the module registry (`project`)
  const scriptProject = d.scripts
    ? createScriptProject({
        loader: createScriptLoader({ api: d.scripts, registry: moduleRegistry }),
        registry: moduleRegistry,
        sceneRegistry: appSceneRegistry, // SB03
        ...(d.scripts.moduleConfig ? { moduleConfig: () => d.scripts!.moduleConfig!() } : {}), // SC04
        playing: () => playing,
        emit: (e) => endpoint.emit({ type: 'scripts.state', ...e }),
      })
    : null;
  // SC01 (decision 0022 D): the iPhone module (`render-riff/iphone`) reads the phone from the
  // stage-3 view's capture (no view: disconnected); its IphoneCamera poses the iPhone Camera
  // SC04: warnings of the script API (vfx burst no-ops, reserved hooks) reach the editor's Console
  setScriptWarnSink((message) => endpoint.emit({ type: 'script.warn', message }));
  setIphoneSource(
    iphoneInput,
    () => runtime?.iphoneFeed() ?? { pose: null, state: 'disconnected' },
  );
  // SA03 (decision 0022 B / E): the component scripts run here, in Play only, on the scene mirror
  const scripts = createScriptOutput({
    ...(scriptProject
      ? {
          reload: (purpose: ScriptLoadPurpose) => reloadScriptProject(scriptProject, purpose),
          locate: (e: unknown) => locateScriptProjectError(scriptProject, e),
        }
      : {}),
    addClient: (c) => addClientRenderHost(d.host, c),
    scene: () => (sceneMirror.source === 'none' ? null : sceneMirror.scene),
    resolveParam: (id) => {
      const v = runtime?.readParam(id) ?? d.host.post.values()[id];
      return typeof v === 'number' ? v : undefined;
    },
    emit: (e) => endpoint.emit({ type: 'script.error', ...e }),
    // SA04: the overridden fields ("Driven by script", the locked gizmo tools), on change only
    emitOverrides: (e) => endpoint.emit({ type: 'script.overrides', ...e }),
    // SA04b: their effective values (the inspector's read-only rows; throttled)
    emitValues: (e) => endpoint.emit({ type: 'script.values', ...e }),
    // SB05: Panic Safe stops the scripts (until a Play / Restart made with Safe off)
    safe: () => d.host.panic.mode() === 'bypass',
    // SC04b: `render-riff/vfx` bursts go to the stage-3 view's VFX lanes (none while it is closed)
    burst: (lane, n) => runtime?.burstVfx(lane, n) ?? false,
    // RC01: a Restart / Stop ends the run's bursts that no lane step consumed yet; a burst needs a live capture
    clearBursts: () => runtime?.clearBursts(),
    captureLive: () => runtime?.captureLive() ?? false,
  });
  // RV02: the Post Process Volume follows script writes (after the scripts, before the views)
  addClientRenderHost(d.host, { order: SCRIPT_CLIENT_ORDER + 10, frame: () => syncPost() });
  // R416 `particles.reset`: the free particles back to their spawn, every VFX lane respawned
  const particlesReset = createParticlesResetTrigger();
  const resetParticles = (from: string) => {
    const free = resetParticlesEngine(engine);
    runtime?.resetParticles();
    console.info(
      `[engine] particles.reset (${from}): free particles ${free ? 're-seeded' : 'not running'}, VFX lanes ${runtime ? 'respawn' : 'closed'}`,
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
    resetParticles('restart');
    for (const set of d.host.post.sets) resetParams(set);
    runtime?.restart();
    for (const id of Object.keys(paramState))
      if (!LAST_GOOD_SETTING_PARAM_IDS.has(id) && !RESERVED_PARAM_IDS.has(id))
        delete paramState[id];
    for (const id of [...userParams])
      if (!LAST_GOOD_SETTING_PARAM_IDS.has(id)) userParams.delete(id);
    // the volume pushes as at a start (only what differs from the defaults just restored)
    postVolume = createPostVolumeOutput();
    let lutPushed = false;
    syncPostVolume(
      postVolume,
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
      sceneMirror.scene,
    );
    if (!lutPushed && lut.path !== '') void setLut('');
    // P403: the previous values are gone (a reload after a restart starts from these)
    if (!sessionResumed) sessionDropped = true;
    if (sessionLoaded !== null && !sessionResumed) sessionLoaded = {};
    sessionSender?.clear();
    console.info(
      `[engine] scene.restart (${from}): the output restarted from the app-start state (${(performance.now() - t0).toFixed(1)} ms)`,
    );
    endpoint.emit({ type: 'scene.restarted' });
  };
  const playTriggers = createPlayTriggers();
  const cameraTriggers = createCameraTriggers();
  // RV02: the last request passed on (dedupe: the same one again within PLAY_REQUEST_DEDUPE_MS)
  let lastRequest: { action: PlayRequest; at: number } | null = null;
  const requestPlay = (action: PlayRequest, from: string) => {
    if (editorLinked) {
      // RV02 (decision 0013: latching actions send the requested absolute state): a toggle here
      // becomes Play or Stop from the state this output runs in, so a key and a MIDI edge (or a
      // double press across the round trip to the editor) give one Play, not Play then Stop
      const asked: PlayRequest = action === 'toggle' ? (playing ? 'stop' : 'play') : action;
      const now = performance.now();
      if (
        lastRequest &&
        lastRequest.action === asked &&
        now - lastRequest.at < PLAY_REQUEST_DEDUPE_MS
      ) {
        console.info(`[engine] play.${asked} (${from}): the same request just went, ignored`);
        return;
      }
      lastRequest = { action: asked, at: now };
      endpoint.emit({ type: 'play.request', action: asked });
      return;
    }
    // no editor: Restart still restarts the output (C403); Play / Stop need the editor's scene
    if (action === 'restart') restart(from);
    else console.warn(`[engine] play.${action} (${from}): no editor linked, ignored`);
  };
  // SA07: the editor's "Keep after Stop" marks on script-driven fields (their values go out unthrottled)
  endpoint.onCommand('script.keep', ({ fields }) => {
    scripts.setKeep(
      Array.isArray(fields)
        ? fields.filter((f) => typeof f?.id === 'string' && typeof f.field === 'string')
        : [],
    );
  });
  endpoint.onCommand('play.set', ({ playing: p, restart: r, target, authored }) => {
    const next = p === true;
    // RV02: the editor sends the authored scene; without it only a fresh Play (restart: its
    // snapshot is the still identical authored scene) may take the mirror. A re-link's snapshot
    // can be the override (output reload while playing): it is never taken as the authored scene.
    if (next && authored && typeof authored.name === 'string' && authored.scene)
      authoredMirror = { name: authored.name, scene: authored.scene };
    else if (next && !playing && r === true && sceneMirror.name !== null)
      authoredMirror = { name: sceneMirror.name, scene: sceneMirror.scene };
    if (!next) authoredMirror = null;
    playTarget = next ? (isPlayTarget(target) ? target : (playTarget ?? 'pie')) : null;
    const wasPlaying = playing;
    playing = next;
    // SA03: Stop tears the instances down, Play starts them fresh. SB05: a Play without a
    // restart is a re-link's resend (the output reloaded), not a press: stopped scripts stay off
    scripts.setPlaying(next, r === true);
    // SB02: Stop imports a save made during the Play (the props schema of Edit)
    if (wasPlaying && !next && scriptProject) stopScriptProject(scriptProject);
    if (r === true) restart(next ? 'play' : 'stop');
    console.info(`[engine] play.set: ${next ? 'Play' : 'Edit'}${r === true ? ' (restarted)' : ''}`);
    endpoint.emit({ type: 'play.state', playing });
  });
  // RV02: a new editor link asks first (before its snapshot / play.set): an editor that reloaded
  // while this output plays adopts the running Play instead of dropping it to Edit
  endpoint.handle('play.link', (): PlayLinkState => ({
    playing,
    target: playing ? playTarget : null,
    relinked: editorLinks > 1,
    scene:
      playing && sceneMirror.name !== null && sceneMirror.source === 'editor'
        ? { name: sceneMirror.name, scene: sceneMirror.scene, runtime: sceneMirror.runtime }
        : null,
  }));
  endpoint.onCommand('play.request', ({ action }) => {
    if (isPlayRequest(action)) requestPlay(action, 'command');
  });
  let sceneSettings: SceneViewSettings = { ...DEFAULT_SCENE_SETTINGS };
  /** RF02: `scene.input` messages of the editor handled (counted in order, after the input). */
  let sceneInputs = 0;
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
      doc: scripts.view(sceneMirror),
      registry: appSceneRegistry,
      playing,
      scriptDriven: scripts.drivenFields(),
    }),
  });
  const syncScene = () => runtime?.setSceneSurfaces({ tab: sceneTab.surface });
  // GV01: set once the Game view tab output exists (below)
  let syncGameTab: () => void = () => {};
  const syncMonitors = () => {
    runtime?.setGameMonitor(canvasOutputSurfaces(d.surfaces, 'gameMonitor'));
    syncScene();
    syncGameTab();
  };
  const syncStage3 = () => {
    const canvas = canvasOutputSurfaces(d.surfaces, 'stage3');
    if (stage3Open && canvas && !runtime) {
      runtime = createStage3Runtime({
        canvas,
        host: d.host,
        engine,
        compile: compiler ? (req) => compiler.compile(req) : null,
        sketch: d.sketch,
        midiSlots: () => midi,
        onMidiSlots: (cb) => {
          midiListeners.add(cb);
          return () => void midiListeners.delete(cb);
        },
        onDiagnostics: emitDiagnostics,
        sceneSettings: () => sceneSettings,
        // SC02: the stage-3 views render the mirror's entities; SA04: with the scripts' override
        // patch applied (the effective scene, its own revision: no op crosses the port)
        scene: () => scripts.view(sceneMirror),
        // SA04b: the patch rides on each Scene view tab frame (the editor lays its hit-tests out
        // on the effective pose of the picture it shows)
        sceneOverrides: () => scripts.patch(),
        sceneInputs: () => sceneInputs,
        // T414: the applied surface() material
        surface: (dev) => surfaceSlot.current(dev),
        // T416: the applied map(p) pipeline of each SDF map file
        sdfPipeline: (file, dev) => (sdfMaps ? pipelineSdfMaps(sdfMaps, file, dev) : null),
        // R416: the `particles.reset` MIDI target resolves in the view's registry too
        particlesReset: particlesReset.set,
        // C403: `scene.restart` too
        sceneRestart: sceneRestart.set,
        // P404: `play.*` triggers too
        playTriggers: playTriggers.set,
        // RV04: `camera.switch.*` triggers too
        cameraTriggers: cameraTriggers.set,
      });
      // A new runtime starts from its defaults: bring back the saved / last known values.
      for (const [id, v] of Object.entries(paramState)) {
        if (!id.startsWith('bloom.') && !id.startsWith('tonemap.') && !RESERVED_PARAM_IDS.has(id))
          runtime.setParam(id, v as ParamValue);
      }
      syncMonitors();
    } else if (runtime && (!stage3Open || !canvas)) {
      readParams(); // the view's params as they are now, not as of the last HUD tick
      runtime.dispose();
      runtime = null;
    }
  };
  const setStage3Open = (open: boolean) => {
    if (open === stage3Open) return;
    stage3Open = open;
    syncStage3();
    // the monitors show views of the stage-3 runtime: they close with it (R401)
    if (!open) for (const m of [...monitors.keys()]) closeMonitor(m, true);
    endpoint.emit({ type: 'stage3.open', open });
    // R413: monitor windows asked for while it was closed
    if (open)
      for (const m of [...pendingMonitors]) {
        pendingMonitors.delete(m);
        setMonitorOpen(m, true);
      }
    // R413 (review 4b F1): a restart comes back with the view as it is now
    if (lastGoodRead) void saveLastGood();
  };
  endpoint.emit({ type: 'stage3.open', open: stage3Open });
  endpoint.onCommand('stage3.setOpen', ({ open }) => {
    userStage3 = true;
    reopenPending = false;
    setStage3Open(open);
  });
  endpoint.onCommand('stage3.input', ({ input }) => runtime?.input(input));
  endpoint.onCommand('stage3.orientationMode', ({ mode }) => runtime?.setOrientationMode(mode));
  endpoint.onCommand('field.action', ({ action }) => runtime?.fieldAction(action));
  endpoint.onCommand('free.reanchor', () => runtime?.reanchorFree());
  endpoint.onCommand('particles.reset', () => resetParticles('command'));
  // P404: Restart = Stop + Play, owned by the editor's Play state (a local restart without one)
  endpoint.onCommand('scene.restart', () => requestPlay('restart', 'command'));
  endpoint.onCommand('param.set', ({ id, value }) => {
    userParams.add(id);
    // host post params (`bloom.*`, `tonemap.*`, T407) exist without the stage-3 view
    if (d.host.post.set(id, value)) return;
    if (id.startsWith('panic.')) {
      setParamAny(d.host.panic.set, id.slice('panic.'.length), value);
      return;
    }
    if (runtime) {
      if (!runtime.setParam(id, value)) console.warn(`[engine] param.set: no param ${id}`);
      return;
    }
    // R413 (review 4b F1): the view is closed: a Lighting / Shadow / SDF value waits for it
    const decl = CLOSED_VIEW_PARAMS.get(id);
    if (!decl) {
      console.warn(`[engine] param.set: ${id} needs the stage-3 view (closed)`);
      return;
    }
    const c = coerce(decl, value);
    if (!c.ok) {
      console.warn(`[engine] param.set: ${id}: ${c.error}`);
      return;
    }
    paramState[id] = (Array.isArray(c.value) ? [...c.value] : c.value) as LastGoodParam;
  });

  const setLut = (path: string) =>
    loadGradeLut(d.host, d.sketch, path).then((status) => {
      lut = status;
      if (status.error) console.warn(`[post] grade.lut: ${status.error}`);
    });
  endpoint.onCommand('grade.lut', ({ path }) => {
    userParams.add(LAST_GOOD_LUT_ID);
    void setLut(path);
  });

  subscribeOutputSurfaces(d.surfaces, (name, canvas) => {
    if (name === 'stage1') attachStage1(canvas);
    else if (name === 'gameMonitor') runtime?.setGameMonitor(canvas);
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
    if (runtime) {
      runtime.dispose();
      runtime = null;
    }
    syncStage3();
    // T409: the user pipelines belonged to the lost device; build them again from the last-good
    // sources. Not awaited: an apply resolves at a frame boundary and the loop restarts after
    // the restore handlers (the passes draw their defaults until the swap).
    for (const id of [...USER_PASS_FUNCTION_IDS, ...[...applied.keys()].filter(isSdfMapId)]) {
      const text = applied.get(id);
      if (text !== undefined) void applierOf(id)?.(text).catch(() => null);
    }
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
  const panicTargets = DEFAULT_MIDI_TARGETS.map((t) =>
    t?.startsWith('panic.') ||
    t?.startsWith('particles.') ||
    t?.startsWith('scene.') ||
    t?.startsWith('play.') ||
    t?.startsWith('camera.switch.')
      ? t
      : null,
  );
  const panicBindings = createControlBindings(panicRegistry, panicTargets, midi);
  midiListeners.add((slots) => {
    applyControlSlots(panicBindings, slots);
    if (pollParticlesResetTrigger(particlesReset)) resetParticles('MIDI');
    if (pollSceneRestartTrigger(sceneRestart)) requestPlay('restart', 'MIDI');
    for (const a of pollPlayTriggers(playTriggers)) requestPlay(a, 'MIDI');
    // RV04: the editor owns the scene (Live is a scene edit): hand the step over
    for (const action of pollCameraTriggers(cameraTriggers)) {
      if (editorLinked) endpoint.emit({ type: 'camera.request', action });
      else console.warn(`[engine] camera.${action} (MIDI): no editor linked, ignored`);
    }
  });

  // --- monitor windows + scene view (T421) ---------------------------------------------------
  const emitMonitors = () =>
    endpoint.emit({
      type: 'monitor.state',
      open: { game: monitors.has('game') },
      scene: { ...sceneSettings },
    });
  const openMonitor = d.openMonitor ?? ((name, o) => openMonitorWindow(name, o));
  const closeMonitor = (m: MonitorName, closeWindow: boolean) => {
    const e = monitors.get(m);
    if (!e) return;
    monitors.delete(m);
    e.detach();
    if (closeWindow) e.win.close();
    emitMonitors();
  };
  const setMonitorOpen = (m: MonitorName, open: boolean) => {
    if (!open) {
      pendingMonitors.delete(m);
      return closeMonitor(m, true);
    }
    if (monitors.has(m)) return;
    if (!stage3Open) {
      // R401: the monitors are views of the stage-3 runtime; without it they would stay black.
      // R413 (review 4b F1): the request is kept and the window opens with the view.
      pendingMonitors.add(m);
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
    monitors.set(m, { win, detach: unSurface });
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
    runtime?.sceneInput(input);
    sceneInputs++;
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
    const patch = gizmosSettingSceneViewPartsOutput(sceneTab.parts, sceneSettings);
    if (patch) {
      sceneSettings = mergeSceneSettings(sceneSettings, patch);
      runtime?.setSceneSettings(sceneSettings);
      emitMonitors();
    }
  });
  // P404 PIE: the Game view tab streams the picture the output renders anyway (stage 3 when open)
  // GV01: a Game view size of another aspect = a second Main Camera render while the tab is open
  const gameTab = createGameTabOutput(d.gameTab);
  syncGameTab = () => runtime?.setGameTabSurface(gameTab.surface);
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
      runtime
        ? canvasOutputSurfaces(d.surfaces, 'stage3')
        : canvasOutputSurfaces(d.surfaces, 'stage1'),
    );
  });
  endpoint.onCommand('scene.settings', ({ settings }) => {
    sceneSettings = mergeSceneSettings(sceneSettings, settings);
    runtime?.setSceneSettings(sceneSettings);
    emitMonitors();
  });
  // The monitors' canvases die with this page: close their windows with it.
  globalThis.addEventListener?.('pagehide', () => {
    for (const m of [...monitors.keys()]) closeMonitor(m, true);
  });

  // --- render resolution (all views) ---------------------------------------------------------
  endpoint.onCommand('render.resolution', ({ preset }) => {
    userParams.add(LAST_GOOD_RESOLUTION_ID);
    setRenderResolutionRenderHost(d.host, preset);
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
            ...window.api?.versions,
            particleCount: getStatsEngine(engine).particleCount,
          }),
        },
        count,
      );
    });
  }

  // --- capture debug view (a dev view in the output window; T411) ----------------------------
  let captureDebugOpen = d.captureDebugOpen ?? false;
  endpoint.onCommand('captureDebug.toggle', () => {
    captureDebugOpen = !captureDebugOpen;
    endpoint.emit({ type: 'captureDebug.open', open: captureDebugOpen });
  });

  // --- SB02: project scripts: the first load (props schemas, diagnostics), then every save ------
  if (scriptProject && d.scripts) {
    d.scripts.onChanged(() => noteScriptsChanged(scriptProject));
    // SB05: main's watchdog hears this page every second (before the first load: its top-level
    // code may hang the page); `live` = project code may be running now
    const scriptsApi = d.scripts;
    const beat = () => scriptsApi.heartbeat(scriptProjectLive(scriptProject, scripts.running()));
    beat();
    (d.setInterval ?? ((cb, ms) => setInterval(cb, ms)))(beat, SCRIPT_HEARTBEAT_MS);
    void reloadScriptProject(scriptProject);
  }

  // --- connect snapshot (T411): a window that (re)connects gets the current state ---------------
  const emitSources = () =>
    endpoint.emit({ type: 'sources.current', sources: Object.fromEntries(applied) });
  endpoint.onConnect(() => {
    endpoint.emit({ type: 'engine.status', status: getStatusEngine(engine) });
    endpoint.emit({ type: 'stage3.open', open: stage3Open });
    emitMonitors();
    if (controller)
      endpoint.emit({ type: 'apply.metrics', samples: samplesApplyMetrics(controller.metrics) });
    emitMidi();
    emitSources();
    endpoint.emit({ type: 'captureDebug.open', open: captureDebugOpen });
    scripts.resendOverrides(); // SA04
    if (scriptProject) endpoint.emit({ type: 'scripts.state', ...scriptProject.state }); // SB02
  });

  // --- HUD tick ------------------------------------------------------------------------------
  const every = d.setInterval ?? ((cb, ms) => setInterval(cb, ms));
  every(() => {
    const s = getStatsEngine(engine);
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
          'grade.lut.path': lut.path,
          'grade.lut.error': lut.error,
        },
        lastGood: { state: restore.state, skipped: [...restore.skipped] },
        reseeds: s.reseeds,
      },
      stage3: runtime?.snapshot() ?? null,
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
  // the scene's authored values, which `syncPost` pushed from the restored scene mirror.
  const restoreParams = (params: LastGood['params']) => {
    for (const [id, v] of Object.entries(settingParams(params))) {
      if (userParams.has(id)) continue;
      if (id === LAST_GOOD_RESOLUTION_ID && isRenderResolutionPreset(v))
        setRenderResolutionRenderHost(d.host, v);
    }
  };
  const restored: Promise<void> =
    lastGoodApi && MEASURE_COUNT <= 0
      ? (async () => {
          const saved = parseLastGood(await lastGoodApi.load().catch(() => null));
          lastGoodRead = true;
          if (!saved) {
            sceneStageDone = true;
            tryResumeSession();
            return;
          }
          // the scene first: every save below writes the mirror's scene back
          if (saved.scene && restoreSceneMirror(sceneMirror, saved.scene)) {
            savedSceneRevision = sceneMirror.revision;
            // P401 / P402: the authored post values; the session's live values come after them
            syncPost();
          }
          sceneStageDone = true;
          tryResumeSession();
          restoreParams(saved.params);
          const sources = Object.entries(saved.sources).filter(([id]) => applierOf(id));
          // R413 (review 4b F1): the stage-3 view was open; reopened under the marker below (a
          // view the editor opened / closed meanwhile is the user's choice and stays)
          const reopen = saved.stage3Open === true && !userStage3 && !stage3Open;
          if (saved.restoring) {
            restore.state = 'skipped';
            restore.skipped = sources.map(([id]) => id);
            console.warn(
              `[engine] last-good: the previous start did not survive restoring its sources; started without them (${restore.skipped.join(', ')})${reopen ? '; the stage-3 view stays closed' : ''}`,
            );
            await saveLastGood(); // clears the marker (and drops the sources: they are not live)
            return;
          }
          for (const [id, v] of sources) if (!userApplied.has(id)) applied.set(id, v);
          if (sources.length === 0 && !reopen) return;
          reopenPending = reopen;
          if (!(await whenEngineReady(engine, 30_000))) {
            // R411 (review 4b F4): the restore never ran; SDF map texts that never went live must
            // not block their files' auto-load (the other texts stay for the next start)
            for (const [id, v] of sources)
              if (isSdfMapId(id) && !userApplied.has(id) && applied.get(id) === v)
                applied.delete(id);
            return;
          }
          restore.state = 'restoring';
          await saveLastGood(); // the marker is on disk before any saved code runs
          // the stage-3 view first (the restored surface / SDF sources then draw in it)
          if (reopenPending && !userStage3) {
            reopenPending = false;
            setStage3Open(true);
          }
          reopenPending = false;
          for (const [id, text] of sources) {
            if (userApplied.has(id)) continue; // the editor applied this function meanwhile
            const apply = applierOf(id)!;
            const o = await apply(text).catch(() => null);
            const failed = o && o.status !== 'applied' && o.status !== 'stale';
            // only drop our own text (a user apply that went live meanwhile stays)
            if (failed && applied.get(id) === text) applied.delete(id);
          }
          restore.baseFrame = statsRenderHost(d.host).rendered;
          void saveLastGood(); // the sources that failed to restore are gone from the file too
          emitSources(); // the editor shows the running code, not only the file text
          console.info(
            `[engine] last-good restored: ${sources.length} sources, ${Object.keys(settingParams(saved.params)).length} settings`,
          );
        })()
      : Promise.resolve();

  return {
    controller,
    engine,
    userPasses,
    stage3: () => runtime,
    scene: sceneMirror,
    restored,
    linkSceneTab: (port) => {
      editorLinked = port !== null; // P404: a new editor link / none
      if (port !== null) editorLinks++;
      if (linkSceneTabOutput(sceneTab, port)) syncScene();
    },
    dispose: () => {
      scripts.dispose();
      setScriptWarnSink(null);
      setIphoneSource(iphoneInput, null);
    },
    playing: () => playing,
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
        cb(canvasOutputSurfaces(d.surfaces, runtime ? 'stage3' : 'stage1')),
      );
    },
    sceneViewState: () =>
      !sceneTab.open || !sceneTab.surface ? 'tabClosed' : runtime ? 'open' : 'stage3Closed',
    sdfMaps: () => (sdfMaps ? statsSdfMaps(sdfMaps) : null),
  };
}
