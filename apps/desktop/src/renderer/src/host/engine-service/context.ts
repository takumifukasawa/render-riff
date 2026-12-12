/**
 * TS05a: the engine service's shared mutable state (host/engine-service.ts `startEngineService`),
 * one plain object the sections read and write through `ctx.<field>`. Only state that more than
 * one section touches lives here; handles built from closures over the service (the script
 * output, the scene / game tab outputs, the apply controller) and the functions stay with the
 * service, which passes them on explicitly.
 */
import type { MonitorName } from '../../../../shared/monitors';
import type { SessionValues } from '../../../../shared/session-values';
import type { LastGoodParam } from '../../../../shared/last-good';
import type { Scene } from '@render-riff/scene';
import type { Engine } from '../../engine/engine';
import type { PlayRequest, PlayTarget } from '../../play/play-mode';
import type { Stage3Runtime } from '../../stage3/stage3-runtime';
import { DEFAULT_SCENE_SETTINGS, type SceneViewSettings } from '../scene-settings';
import { createSceneMirror, type SceneMirror } from '../../scene/scene-mirror';
import type { MonitorWindow } from '../monitor-windows';
import { createPostVolumeOutput, type PostVolumeOutput } from '../post-volume';
import type { LastGoodRestoreState } from '../protocol';
import type { EngineEndpoint } from '../transport';
import type { LutStatus } from '../user-passes';
import { createTimelineParamPort, type TimelineParamPort } from './timeline-params';

export const MIDI_SLOTS = 16;

export type EngineContext = {
  readonly endpoint: EngineEndpoint;
  readonly engine: Engine;

  // --- last-good (T410) ----------------------------------------------------------------------
  /** The text of every function whose apply succeeded. */
  readonly applied: Map<string, string>;
  /**
   * The last known value of every param (host post params + the stage-3 HUD params, kept while
   * the view is closed); also the LUT path and the render preset (RESERVED_PARAM_IDS).
   */
  readonly paramState: Record<string, LastGoodParam>;
  /** Function ids the editor applied this session (the start restore never overrides them). */
  readonly userApplied: Set<string>;
  /** Param ids the editor set this session (the start restore never overrides them). */
  readonly userParams: Set<string>;
  /**
   * TL18: the timeline's param write port (its resolver is set by ./timeline.ts). A param it holds
   * is saved with its base (`timelineParamBases`), never with the value the timeline shows.
   */
  readonly timelineParams: TimelineParamPort;
  lut: LutStatus;
  /** Start restore + crash-loop breaker state (R401; `hud.tick` `engine.lastGood`). */
  readonly restore: { state: LastGoodRestoreState; skipped: string[]; baseFrame: number | null };
  /**
   * R413 (R411 residual): crash-loop marker around SDF map auto-loads (files never in last-good):
   * `running` applies in flight; `baseFrame` = host frame count when the last one ended (the
   * marker goes AUTO_LOAD_STABLE_FRAMES later).
   */
  readonly autoGuard: { running: number; baseFrame: number | null };
  /** RV02: the scene entry of this page's last last-good save (kept while the authored is unknown). */
  lastSavedScene: { name: string; scene: Scene } | null;
  savedSceneRevision: number;
  /**
   * R413: the saved last-good file was read (or there is none): from then on an open / close of
   * the stage-3 view is saved at once (before, a save could only drop what the file holds).
   */
  lastGoodRead: boolean;

  // --- scene mirror (SC01) + Post Process Volume (P401) ----------------------------------------
  /**
   * The scene mirror (decision 0014 Q17: the editor owns the scene, this window renders the last
   * one it received); saved in last-good with the params, restored at start.
   */
  readonly sceneMirror: SceneMirror;
  postVolume: PostVolumeOutput;

  // --- Play / Stop (P404, decision 0015 Q110) --------------------------------------------------
  /** The editor owns the state; the output runs in it. Edit (the start) = behaviours paused. */
  playing: boolean;
  /** P404: an editor is linked (a Play request has somewhere to go). */
  editorLinked: boolean;
  /** P404: the authored scene while playing (last-good keeps it, not the Play override). */
  authoredMirror: { name: string; scene: Scene } | null;
  /** RV02: where the running world is shown (the editor says so; reported back on a new link). */
  playTarget: PlayTarget | null;
  /** RV02: editor links this page has had (a second one = the editor reloaded / crashed). */
  editorLinks: number;
  /** RV02: the last request passed on (dedupe: the same one again within PLAY_REQUEST_DEDUPE_MS). */
  lastRequest: { action: PlayRequest; at: number } | null;

  // --- live values of the running app session (P403) -------------------------------------------
  /** The previous page's values (null: not loaded yet). */
  sessionLoaded: SessionValues | null;
  /** C403: a Restart before the resume: the previous page's values are not resumed. */
  sessionDropped: boolean;
  /** The scene mirror has its first content (last-good restore) and syncPost ran for it. */
  sceneStageDone: boolean;
  sessionResumed: boolean;
  /** Sends are open: this page resumed (or had nothing to resume). */
  sessionLive: boolean;

  // --- MIDI mirror -----------------------------------------------------------------------------
  readonly midi: Float32Array;
  readonly midiListeners: Set<(s: Float32Array) => void>;

  // --- stage 3, monitors, scene view -----------------------------------------------------------
  runtime: Stage3Runtime | null;
  stage3Open: boolean;
  /** R413: the editor opened / closed the view this session (the start restore never overrides it). */
  userStage3: boolean;
  /** R413: the start restore will reopen the view (saved last-good `stage3Open`). */
  reopenPending: boolean;
  /** R413: monitor windows asked for while the view was closed: opened with it. */
  readonly pendingMonitors: Set<MonitorName>;
  readonly monitors: Map<MonitorName, { win: MonitorWindow; detach: () => void }>;
  sceneSettings: SceneViewSettings;
  /** RF02: `scene.input` messages of the editor handled (counted in order, after the input). */
  sceneInputs: number;
  /** Capture debug view (a dev view in the output window; T411). */
  captureDebugOpen: boolean;
};

export type EngineContextOptions = {
  endpoint: EngineEndpoint;
  engine: Engine;
  /** The stage-3 view is open at start. */
  stage3Open: boolean;
  /** The capture debug view is open at start. */
  captureDebugOpen: boolean;
  /** A session store exists: the previous page's values are loaded (`sessionLoaded` null until then). */
  session: boolean;
  /** A last-good file is read at start (the scene stage and `lastGoodRead` wait for it). */
  lastGood: boolean;
};

export function createEngineContext(o: EngineContextOptions): EngineContext {
  const sceneMirror = createSceneMirror();
  return {
    endpoint: o.endpoint,
    engine: o.engine,
    applied: new Map(),
    paramState: {},
    userApplied: new Set(),
    userParams: new Set(),
    timelineParams: createTimelineParamPort(),
    lut: { path: '', error: '' },
    restore: { state: 'none', skipped: [], baseFrame: null },
    autoGuard: { running: 0, baseFrame: null },
    lastSavedScene: null,
    savedSceneRevision: sceneMirror.revision,
    lastGoodRead: !o.lastGood,
    sceneMirror,
    postVolume: createPostVolumeOutput(),
    playing: false,
    editorLinked: false,
    authoredMirror: null,
    playTarget: null,
    editorLinks: 0,
    lastRequest: null,
    sessionLoaded: o.session ? null : {},
    sessionDropped: false,
    sceneStageDone: !o.lastGood,
    sessionResumed: false,
    sessionLive: false,
    midi: new Float32Array(MIDI_SLOTS),
    midiListeners: new Set(),
    runtime: null,
    stage3Open: o.stage3Open,
    userStage3: false,
    reopenPending: false,
    pendingMonitors: new Set(),
    monitors: new Map(),
    sceneSettings: { ...DEFAULT_SCENE_SETTINGS },
    sceneInputs: 0,
    captureDebugOpen: o.captureDebugOpen,
  };
}
