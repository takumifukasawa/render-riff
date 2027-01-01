import type { TextureFilesApi } from './texture-files';
import type { PanelId } from './panels';
import type { FunctionFiles } from './function-files';
import type { Look } from './project-look';
import type { MidiTargetChange, ProjectMidiTargets } from './project-midi';
import type { ProjectRenameResult } from './project-rename-refs';
import type {
  CaptureCandidate,
  CaptureStatus,
  CaptureStreamSettings,
  CaptureTarget,
  PlaybackStatus,
  RecordingInfo,
  RecordingStatus,
} from './capture';
import type { CompileRequest, CompileResponse } from './compiler-protocol';
import type { LastGood, LastGoodParam } from './last-good';
import type { ScriptModulesInfo, ScriptsBegin } from './scripts';
import type { ScriptLoadPurpose, ScriptTrustApi } from './script-safety';
import type { ScriptToolsApi } from './script-tools';
import type { PlacementSettings, PlacementState } from './output-placement';
import type { PlaySettings } from './play-settings';
import type { RemoteLayoutState } from './remote/layout';
import type {
  ProjectFileResult,
  ProjectFileTarget,
  ProjectRefsResult,
  ProjectTrashResult,
} from './project-files';
import type { AudioImportResult, AudioSnapshot } from './audio-files';
import type { ProjectTreeListing } from './project-tree';
import type { SceneSaveAnswer, SceneSaveMode } from './scene-save';
import type { UiLayoutState } from './ui-layout';
import type { AppMenuModel } from './app-menu';
import type { BrowseResult, ChooseStart, FolderListing } from './folder-browse';
import type {
  ImportAsk,
  ProjectChoice,
  ProjectInfo,
  ProjectMenuRequest,
  ProjectSwitch,
  RecentProject,
} from './project-switch';
import type { ModuleInfo, Scene } from '@render-riff/scene';
import type { ModulesSetAnswer } from './api/methods-modules';
import type { ExportRunAnswer, ExportWindowInfo } from './export/report';
import type { ExportShaders } from './export/shader-table';
import type { LeaveKind } from './editor-ask';
import type { ApiCall, ApiReply } from './api/protocol';
import type {
  TimelineCreateOptions,
  TimelineSnapshot,
  TimelineWriteResult,
} from './timeline-files';

/**
 * TL07 (decision 0028): the project's `timelines/*.timeline.json`, read-only, both windows.
 * `get` pulls the current snapshot (call it once after load); `onSnapshot` receives every later one
 * (compare `seq`: a snapshot older than the one already held is dropped).
 */
export interface TimelineFilesApi {
  get(): Promise<TimelineSnapshot>;
  onSnapshot(cb: (snapshot: TimelineSnapshot) => void): () => void;
  /** TB2: editor window only (main refuses the output). Writes `text` atomically; its rev. */
  save(name: string, text: string): Promise<TimelineWriteResult>;
  /** TB2: editor window only. A new file with the defaults; an existing one is refused. */
  create(name: string, opts?: TimelineCreateOptions): Promise<TimelineWriteResult>;
}

/** G5P3a: the project folders `SketchApi.watchFolder` takes. */
export type WatchedFolder = 'materials' | 'post';
export type FolderFile = { file: string; text: string };
export type FolderChange =
  | { folder: WatchedFolder; file: string; kind: 'added' | 'changed'; text: string }
  | { folder: WatchedFolder; file: string; kind: 'removed' };
/** What main sends about a watched folder: a change, or the misnamed files it has now. */
export type FolderNews = { change: FolderChange } | { folder: WatchedFolder; misnamed: string[] };
export type FolderWatchHandlers = {
  /** Called once, first: the files the folder has now (sorted; [] when there is no folder). */
  onFiles(files: FolderFile[]): void;
  /** Every difference after that, made outside this app. */
  onChange(change: FolderChange): void;
  /**
   * All the files that are not read because of their name (`isMisnamedFile`), when that list
   * changes; after `onFiles`, unless there are none.
   */
  onMisnamed?(files: string[]): void;
  /** Instead of `onFiles`: the folder cannot be watched; nothing else is called. */
  onError?(message: string): void;
};

/** Answer of `SketchApi.replace`: `current` = the text the file has now (null: no such file). */
export type SketchReplaceResult = { ok: true } | { ok: false; current: string | null };

/** Shape of `window.api` exposed by the preload script. Later tasks extend it. */
export interface SketchApi {
  /**
   * `sketches/<name>/<file>` (default file `acceleration.glsl`). A missing non-default file is
   * created from `fallback` (the editable function's default text) when given.
   */
  load(name: string, file?: string, fallback?: string): Promise<string>;
  /**
   * PB07 (Q130): the project's function file map (function id -> `<sketch>/<file>`), read from
   * `project.json`; `{}` = every function uses its default path. Both windows (the output side
   * loads the lane / field sources from these files).
   */
  functionFiles(): Promise<FunctionFiles>;
  /** G1c: the file names in `<project>/<name>/` (sketch files only, sorted; [] when absent). */
  list(name: string): Promise<string[]>;
  save(name: string, text: string, file?: string): Promise<void>;
  /**
   * G5P4: write `text` only if the file still has the text `expected` (null: only if there is no
   * such file). Else nothing is written and `current` is what the file has now (null: gone).
   */
  replace(
    name: string,
    file: string,
    text: string,
    expected: string | null,
  ): Promise<SketchReplaceResult>;
  /**
   * Fires when a loaded file changes on disk outside this app (`file` is absent for the default
   * `acceleration.glsl`), except in a folder this window watches (`watchFolder`). Returns an unsubscribe function.
   */
  onExternalChange(cb: (change: { name: string; file?: string; text: string }) => void): () => void;
  /**
   * G5P3a: watch a whole project folder, whether it exists yet or not: `*.glsl` and
   * `*.material.json` of `materials/`, `*.post.json` of `post/`. An atomic save is one `changed`; a
   * `save` of this app (either window) is not reported, a new file made by one included. While this
   * window watches a folder, `onExternalChange` says nothing about the files it loads from it.
   * Returns an unsubscribe function.
   */
  watchFolder(folder: WatchedFolder, on: FolderWatchHandlers): () => void;
}

export interface CaptureApi {
  /**
   * USB (usbmux) devices seen so far (starts USB discovery on first call). Wi-Fi (Bonjour)
   * devices are included, and Bonjour browsing started (which may raise the macOS Local Network
   * prompt), only with `includeWifi: true`.
   */
  list(opts?: { includeWifi?: boolean }): Promise<CaptureCandidate[]>;
  /** Connect (and keep reconnecting) to a target; replaces the previous one. */
  connect(target: CaptureTarget): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * Ask the phone for a different RGB size / JPEG quality / fps on the current connection
   * (a `config` message; the phone clamps to its limits). Ranges: width 16..1920, height
   * 16..1440 (integers), quality 0.05..1, fps 1..60; anything else rejects. Applies to this
   * connection only (kept across automatic reconnects); a new `connect` starts from the
   * phone's defaults again.
   */
  configure(settings: CaptureStreamSettings): Promise<void>;
  /**
   * Record the live feed to `<userData>/recordings/<timestamp>.rrclip` (wire frames verbatim).
   * Stops by itself after `maxSeconds` (default 60). Rejects if already recording.
   */
  startRecording(opts?: { maxSeconds?: number }): Promise<RecordingStatus>;
  /** Finish the recording (writes the index) and return its final status. */
  stopRecording(): Promise<RecordingStatus>;
  /** Clips on disk, newest first. */
  listRecordings(): Promise<RecordingInfo[]>;
  /**
   * Play a clip through the same frame port as live (frames carry `source: 'recorded'`), at the
   * original pace. While it plays, live frames are not forwarded. Replaces a running playback.
   */
  play(opts: { file: string; loop: boolean }): Promise<PlaybackStatus>;
  stopPlayback(): Promise<PlaybackStatus>;
  pausePlayback(paused: boolean): Promise<PlaybackStatus>;
  /** Loop the running playback, or let it stop at the end of this pass (nothing plays: no effect). */
  loopPlayback(loop: boolean): Promise<PlaybackStatus>;
  /** Make `index` the next frame played (paused: emit it now). */
  seekPlayback(index: number): Promise<PlaybackStatus>;
  /** Status pushes (state changes immediately, stats about twice a second). Returns unsubscribe. */
  onStatus(cb: (s: CaptureStatus) => void): () => void;
  /**
   * Ask for the frame MessagePort. It is delivered to the page as a window `message` event
   * `{ type: CAPTURE_PORT_TAG }` with the port in `event.ports[0]`, now and again after every
   * page load or capture-utility restart.
   */
  requestFramePort(): void;
}

/** Last-good persistence (T410, decision 0011 #15): the output side's sources + params. */
export interface LastGoodApi {
  /** The saved document (null: none yet, unreadable or foreign). */
  load(): Promise<LastGood | null>;
  /** Atomically replace the saved document. */
  save(data: LastGood): Promise<void>;
}

/** Live param values of the running app session (P403): kept in main's memory, output only. */
export interface SessionValuesApi {
  /** The values the previous output page of this app session sent ({} on a fresh app). */
  load(): Promise<Record<string, LastGoodParam>>;
  /** Replace the stored values (rate-limited by the caller). */
  save(values: Record<string, LastGoodParam>): Promise<void>;
}

export interface MenuApi {
  /** The View > Stage 3 camera view menu item was chosen. Returns unsubscribe. */
  onStage3Toggle(cb: () => void): () => void;
  /** U07: Window > Panels > <panel> was chosen (only known panel ids arrive). Returns unsubscribe. */
  onShowPanel(cb: (id: PanelId) => void): () => void;
  /** PJ02: File > New Project / Open Project / Open Recent was chosen. Returns unsubscribe. */
  onProject(cb: (req: ProjectMenuRequest) => void): () => void;
}

/** PJ02 (decision 0016): which project is open and how to switch. Editor window only. */
export interface ProjectLookApi {
  get(): Promise<Look>;
  set(look: Look): Promise<{ look: Look; problem: string | null }>;
}

/**
 * VM1: which param each MIDI slot drives in this project (`settings.midi.targets` of
 * project.json). Both windows read it and hear every change; the editor changes it.
 */
export interface MidiTargetsApi {
  get(): Promise<ProjectMidiTargets>;
  /** Returns unsubscribe. */
  onChanged(cb: (t: ProjectMidiTargets) => void): () => void;
  /** Editor window only: change one slot; `problem` says why project.json was not written. */
  set?(slot: number, change: MidiTargetChange): Promise<{ problem: string | null }>;
}

export interface ProjectApi {
  info(): Promise<ProjectInfo>;
  recent(): Promise<RecentProject[]>;
  /**
   * Start Open / New Project: where the in-app folder browser opens (UI04, decision 0017; no OS
   * dialog). An e2e build answers at once (`mode: 'hook'`). Nothing is created or switched yet.
   */
  choose(kind: ProjectChoice): Promise<ChooseStart>;
  /**
   * UI04: check the folder the browser's "Choose" picked (Open: an existing folder; New: a new or
   * empty folder) and record it as this flow's answer, the only folder `switchTo` then takes.
   * Resolves the canonical path, or why it cannot be used (shown inside the browser).
   */
  confirmChoice(kind: ProjectChoice, path: string): Promise<BrowseResult<{ path: string }>>;
  /** UI04: the in-app folder browser's file listing (editor only; one folder per call). */
  browse: FolderBrowseApi;
  /**
   * PJ04: after `choose('new')`, whether to ask about importing the current work: the counts to
   * show (asked in the editor, UI04), nothing to ask, or an e2e answer.
   */
  chooseImport(): Promise<ImportAsk>;
  /** Create (new) / open and relaunch the app into the project. Resolves just before the relaunch. */
  switchTo(target: ProjectSwitch): Promise<void>;
  /** Forget every recent project (the project that opens at start is kept). */
  clearRecent(): Promise<RecentProject[]>;
  /** Forget one recent project (a missing folder in the list). */
  removeRecent(path: string): Promise<RecentProject[]>;
  /** RV01: the recent list changed in main (menu Remove Missing / Clear Recent). Returns unsubscribe. */
  onRecentChanged(cb: (recent: RecentProject[]) => void): () => void;
  /**
   * Decision 0042 §5: the modules that are off (project.json `settings.modules`, main's view);
   * a plugin's panel and header chip go away while its module is in the list.
   */
  modules: {
    inactive(): Promise<string[]>;
    onInactiveChanged(cb: (inactive: string[]) => void): () => void;
    /** F5-6: every module with its state as project.json has it now. */
    list(): Promise<ModuleInfo[]>;
    /**
     * F5-6: switch plugin `name` on or off (main writes project.json, then the gate; the scripts
     * see it at the next Play / Restart). `problem` says why nothing was written.
     */
    set(name: string, enabled: boolean): Promise<ModulesSetAnswer>;
  };
  /** PB02: the Project panel's file operations (main writes; paths relative to the project). */
  files: ProjectFilesApi;
  /**
   * UI06: the project's code overlay look (`settings.look` of project.json; Dense when absent).
   * `set` sanitises in main, writes project.json and resolves the stored look, or the problem.
   */
  look: ProjectLookApi;
}

/**
 * UI04 (decision 0017): the editor's designed title bar on Windows / Linux (frameless window).
 * Editor window only; main acts on the sender's own window.
 */
export interface ChromeApi {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  /** The installed application menu as data (File / Edit / View / Window). */
  menuModel(): Promise<AppMenuModel>;
  /** Run the item at a path of the model; resolves whether it ran (separators / submenus never run). */
  runMenu(path: number[]): Promise<boolean>;
  /** The window was maximised / restored. Returns unsubscribe. */
  onMaximizedChanged(cb: (maximized: boolean) => void): () => void;
}

/** UI04: list / create folders for the in-app folder browser. Results carry a reason, never throw. */
export interface FolderBrowseApi {
  list(path: string, showHidden: boolean): Promise<BrowseResult<{ listing: FolderListing }>>;
  create(parent: string, name: string): Promise<BrowseResult<{ path: string }>>;
}

/**
 * PB02 (decision 0016 Q124): file operations in the open project. Every write is main's (rooted
 * by projectPath + the realpath guard). A refusal resolves `{ ok: false, reason }` (shown inline);
 * a malformed payload rejects.
 */
export interface ProjectFilesApi {
  /** A new folder `new-folder[-n]` in `parent` (`''` = the project root); resolves its path. */
  newFolder(parent: string): Promise<ProjectFileResult>;
  /** A new `new-shader[-n].glsl` from the shader template in `parent`. */
  newShader(parent: string): Promise<ProjectFileResult>;
  /**
   * Rename in place (never over an existing item; project.json refused). Resolves the new path.
   * PB06: main also rewrites the references in the saved scenes it may write (`refs`).
   */
  rename(path: string, name: string, functions?: FunctionFiles): Promise<ProjectRenameResult>;
  /** Move to the OS trash (never deleted). */
  trash(paths: string[]): Promise<ProjectTrashResult>;
  /** Show in Finder / Explorer. */
  reveal(target: ProjectFileTarget): Promise<ProjectFileResult>;
  /** Copy the project-relative (a recording: its file name) or the absolute path. */
  copyPath(target: ProjectFileTarget, absolute: boolean): Promise<ProjectFileResult>;
  /**
   * PF01: the files the project's saved scenes (`scenes/*.scene.json`) use, read now (bounded;
   * `incomplete` says what was not read). The open scene's unsaved edits are the renderer's.
   */
  references(): Promise<ProjectRefsResult>;
}

/** The editor <-> output protocol port (T411). */
export interface EnginePortApi {
  /**
   * Ask for this window's end of the editor <-> output channel. It is delivered to the page as a
   * window `message` event `{ type: ENGINE_PORT_TAG }` with the port in `event.ports[0]` (and the
   * scene-view frame port in `event.ports[1]`, SC08): now if one is held, and again whenever main
   * links the windows anew (either window reloaded).
   */
  requestPort(): void;
}

/**
 * Output window placement (T412, decision 0011 #5). Main owns the window, so this is IPC to main
 * (not the editor <-> output port). In background mode `set` is accepted and remembered but the
 * window stays off-screen (`state.target === 'offscreen'`).
 */
export interface PlacementApi {
  get(): Promise<PlacementState>;
  set(settings: PlacementSettings): Promise<PlacementState>;
  /**
   * T423: toggle the manual borderless fullscreen (fills the display the output window is on; again
   * = back to the windowed bounds). Reaches main through IPC like `set` (main owns the window).
   * Background mode: the state flips but the window stays off-screen.
   */
  toggleFullscreen(): Promise<PlacementState>;
  /** Pushed on every re-placement (display added / removed / changed, new settings). */
  onChange(cb: (s: PlacementState) => void): () => void;
  /** P404: show the output window where it is placed (Play Standalone). Editor only. */
  show(): Promise<PlacementState>;
  /** P404: hide the output window (it keeps rendering). Editor only. */
  hide(): Promise<PlacementState>;
}

/** P404: the Play settings (shared/play-settings.ts), persisted by main. Editor window only. */
export interface PlaySettingsApi {
  get(): Promise<PlaySettings>;
  /** CA4: only the keys given change. */
  set(s: Partial<PlaySettings>): Promise<PlaySettings>;
}

/**
 * CA4 (decision 0037 §3): the output window's audio clock inputs. Output window only.
 */
export interface OutputAudioApi {
  /** §3.12: background mode: the page's AudioContext uses `sinkId: {type: 'none'}` (nothing sounds). */
  readonly background: boolean;
  /** The project's `audio/` list (its mtimes are the decode cache key). */
  files(): Promise<AudioSnapshot>;
  onFiles(cb: (s: AudioSnapshot) => void): () => void;
  /** §3.10 (U7): the A/V offset (ms) of the Play settings, and its changes. */
  avOffsetMs(): Promise<number>;
  onAvOffsetMs(cb: (ms: number) => void): () => void;
}

/** F5-3b: the iPhone remote layout main serves (`remote.json` or the MIDI default). Output only. */
export interface RemoteLayoutApi {
  get(): Promise<RemoteLayoutState>;
  onChange(cb: (s: RemoteLayoutState) => void): () => void;
}

/** U02: the editor's docking layout state, persisted app-wide by main. Editor window only. */
export interface UiLayoutApi {
  /** The saved state (the default when none / unreadable / unknown version). */
  load(): Promise<UiLayoutState>;
  /** Atomically replace the saved state. */
  save(state: UiLayoutState): Promise<void>;
  /**
   * MD1: main asks for the pending save before it quits: `flush` calls `save` at once when a
   * change waits. Returns stop.
   */
  onFlush(flush: () => void): () => void;
}

/**
 * CA2 (decision 0037 §2.1): the project's `audio/` folder. Editor window only. `get` pulls the
 * list (call it once after load), `onSnapshot` receives every later one (compare `seq`).
 */
export interface AudioFilesApi {
  get(): Promise<AudioSnapshot>;
  onSnapshot(cb: (snapshot: AudioSnapshot) => void): () => void;
  /** The OS paths of dropped / chosen `File`s (a sandboxed page cannot read `File.path`). */
  pathsOf(files: readonly File[]): string[];
  /** Copy audio files (OS paths) into `audio/`; the rest of the drop is skipped with a reason. */
  importFiles(paths: readonly string[]): Promise<AudioImportResult>;
}

/** U05: read-only asset lists for the editor's Assets panel. Editor window only. */
export interface AssetsApi {
  /** PJ03: the project folder's tree (bounded, read-only; dot-files and node_modules left out). */
  listTree(): Promise<ProjectTreeListing>;
}

/** Where a loaded scene came from (SC01). */
export type SceneLoadOrigin =
  /** the scene file */
  | 'file'
  /** no file yet: the default scene was created and written */
  | 'created'
  /** the file was bad (kept as `.bad`): the scene the output last rendered (last-good.json) */
  | 'last-good'
  /** the file was bad and last-good has no scene of that name: the default scene (SC05) */
  | 'default'
  /** no scene API, or the load failed (renderer side): an empty scene, not saved over the file */
  | 'empty'
  /**
   * R411: the file exists but could not be read (EACCES / EBUSY / EMFILE...), or it is bad and
   * its `.bad` copy could not be made: last-good's scene, else the default, shown but never saved
   * over the file (no autosave in this page; reload once the file is readable)
   */
  | 'unreadable';

export interface SceneLoadResult {
  name: string;
  scene: Scene;
  origin: SceneLoadOrigin;
  /** Why the file was not used (origin `last-good` / `default` / `empty` / `unreadable`). */
  problem?: string;
  /**
   * A401: origin `file` of an older scene version, migrated on load (the editor saves it back
   * once as the current version; main kept a copy of the old file at `<file>.v<n>`).
   */
  migratedFrom?: number;
}

/** SC01: the authored scene files (`<sketch folder>/scenes/<name>.scene.json`). Editor only. */
export interface SceneApi {
  load(name: string): Promise<SceneLoadResult>;
  /**
   * Atomically replace the file (main validates the scene first). SV1: not when it was changed
   * outside the app (`conflict` in the answer; the modes: shared/scene-save.ts).
   */
  save(name: string, scene: Scene, mode?: SceneSaveMode): Promise<SceneSaveAnswer>;
  /** SV1: main asks for the pending edits before it quits; returns stop. */
  onFlush(flush: () => unknown): () => void;
  /** PB03: the project's scene names (`scenes/<name>.scene.json`), `main` first. */
  list(): Promise<string[]>;
  /** PB03: the scene this project opens on (remembered per project; `problem` = fell back to main). */
  openName(): Promise<{ name: string; problem?: string }>;
  /** PB03: remember the open scene of this project (userData, not project.json). */
  remember(name: string): Promise<void>;
  /** PB03 New Scene: create `scenes/<name>.scene.json` from the default scene (never overwrites). */
  create(name: string): Promise<void>;
}

export interface PreloadApi {
  versions: { electron: string; chrome: string };
  /** Output window only (the editor's preload has no compiler: it sends protocol messages). */
  compiler?: {
    /** Only (sketchPath, fragmentId, code, revision) crosses; the reply echoes the revision. */
    compile(req: CompileRequest): Promise<CompileResponse>;
    /** Respawn the compiler process after it gave up (crash cap): the "Restart compiler" action. */
    restart(): Promise<void>;
  };
  sketch: SketchApi;
  /** M4T: the images of `textures/`. */
  textures: TextureFilesApi;
  /** TL07: both windows. */
  timelineFiles: TimelineFilesApi;
  capture: CaptureApi;
  menu: MenuApi;
  /** Output window only. */
  lastGood?: LastGoodApi;
  /** Output window only (P403). */
  sessionValues?: SessionValuesApi;
  engine: EnginePortApi;
  placement: PlacementApi;
  /** Editor window only. */
  uiLayout?: UiLayoutApi;
  /** Editor window only. */
  assets?: AssetsApi;
  /** Editor window only (CA2). */
  audioFiles?: AudioFilesApi;
  /** Editor window only (SC01). */
  scene?: SceneApi;
  /** Editor window only (P404). */
  playSettings?: PlaySettingsApi;
  /** Output window only (CA4): the audio clock's background flag, audio list and A/V offset. */
  outputAudio?: OutputAudioApi;
  /** Output window only (F5-3b): the iPhone remote layout. */
  remoteLayout?: RemoteLayoutApi;
  /** VM1: the project's MIDI slot -> param assignments. */
  midiTargets?: MidiTargetsApi;
  /** Editor window only (PJ02). */
  project?: ProjectApi;
  /** Editor window only (UI04): the designed title bar's window buttons and menu. */
  chrome?: ChromeApi;
  /** AI01: both windows, the external API's calls routed to this window (renderer/src/api/). */
  control?: ControlApi;
  /** Output window only (SB02): the project scripts loader. */
  scripts?: ScriptsApi;
  /** Editor window only (SB05): the scripts' trust prompt. */
  scriptTrust?: ScriptTrustApi;
  /** Editor window only (SB06): `scripts.status` and Open in editor. */
  scriptTools?: ScriptToolsApi;
  /** Editor window only (F6-8): the web player export behind File > Export Web Player... */
  exportWeb?: ExportWebApi;
  /** Editor window only (MS1): main's questions about unsaved shader text. */
  unsaved?: UnsavedApi;
}

/** MS1: each returns stop. */
export interface UnsavedApi {
  /** The names of the functions with unsaved text now. */
  onList(get: () => readonly string[]): () => void;
  /** Before the app quits / this window reloads or closes: false = the user stays. */
  onAsk(ask: (kind: LeaveKind) => Promise<boolean>): () => void;
}

/**
 * F6-8: the export folder is picked in the in-app folder browser (`choose` = where it starts,
 * `confirmChoice` = main's check; main records the folder), then `run` writes the export from
 * `info` into the recorded folder.
 */
export interface ExportWebApi {
  choose(): Promise<ChooseStart>;
  confirmChoice(path: string): Promise<BrowseResult<{ path: string }>>;
  /** `{write: false}`: the report for the recorded folder, nothing written, the folder kept (F6-R2). */
  run(info: ExportWindowInfo, opts?: { write?: boolean }): Promise<ExportRunAnswer>;
  /**
   * MD1: during a writing `run` main asks for the output's shader table again right before it
   * writes (a table that moved stops the export). Returns stop.
   */
  onShadersNow(get: () => Promise<ExportShaders>): () => void;
}

/** SB02 (decision 0022 E): the output window's side of the project scripts loader. */
export interface ScriptsApi {
  /**
   * A new generation: main lists, strips and rewrites `<project>/scripts/**` now. SB05: `purpose`
   * (default `schema`) lets main's gate restart stopped scripts on Play only; a project not
   * trusted / stopped answers a generation with no files and the reason as its diagnostic.
   */
  begin(modules: ScriptModulesInfo, purpose?: ScriptLoadPurpose): Promise<ScriptsBegin>;
  /**
   * SC04: the project's `settings.modules` as written in project.json (read fresh from the file;
   * `undefined` when absent or the file is unusable). The output turns it into the modules'
   * enabled state before each load. Absent: all plugins on.
   */
  moduleConfig?(): Promise<unknown>;
  /** SB05: the watchdog's heartbeat (every second; `live` = project scripts may be running). */
  heartbeat(live: boolean): void;
  /**
   * RB02: main is showing the trust prompt now (a `begin` waiting for it is not a hang: its
   * timeout starts again). Absent / rejected = not asking.
   */
  trustAsking?(): Promise<boolean>;
  /** Where a script is imported from instead of `rr-script:` (the browser dev version only). */
  url?(gen: number, path: string): string;
  /** A file under `<project>/scripts` changed (debounced). Returns unsubscribe. */
  onChanged(cb: () => void): () => void;
}

/**
 * AI01 (decision 0021 A1): the external API's calls main routes to this window. The page answers
 * every call with `reply` (same id) and says `ready` once its handlers are registered.
 */
export interface ControlApi {
  /** Calls from main (only well-formed ones arrive). Returns unsubscribe. */
  onCall(cb: (call: ApiCall) => void): () => void;
  reply(reply: ApiReply): void;
  ready(): void;
}
