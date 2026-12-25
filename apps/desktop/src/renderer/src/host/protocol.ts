/**
 * THE editor/UI <-> engine message protocol (decision 0011 #2, #3; T403, T411). Every call from
 * the editor window (React / UI code) into the engine side (the output window), and every
 * engine -> UI notification, is one of the messages below. They travel over a `MessagePort`
 * between the two windows (T411; transport.ts), so:
 *
 * - every payload is structured-clone-able plain data (no functions, no class instances, no GPU
 *   objects); the in-process transport clones by default to keep that true;
 * - compilation stays on the engine side: the UI sends GLSL source, the engine compiles, applies
 *   (RevisionGate) and answers with the revision, status and diagnostics.
 *
 * Kinds: `EngineCommand` (UI -> engine, fire and forget), `EngineRequests` (UI -> engine with one
 * reply), `EngineEvent` (engine -> UI). Type-only imports: this module has no runtime deps.
 *
 * Not in the protocol (output page only): the canvases the host renders into
 * (`host/surfaces.ts`), the capture debug view's canvases, the e2e / dev test hooks (one set per
 * window, live/test-hooks.ts).
 */
import type { FieldStats } from '@render-riff/field';
import type { ParamDecl, ParamValue } from '@render-riff/params';
import type { GraphCapture } from '@render-riff/render-graph';
import type {
  Entity,
  ModuleInfo,
  OverridePatch,
  PropMeta,
  Scene,
  SceneLayer,
  SceneOp,
} from '@render-riff/scene';
import type { ScriptDiagnostic } from '../../../shared/scripts';
import type { TimelineFileEntry } from '../../../shared/timeline-files';
import type { ExportSettings } from '../../../shared/export/report';
import type { ExportShaders } from '../../../shared/export/shader-table';
import type { DocOp } from '@render-riff/timeline';
import type { ApiErrorBody } from '../../../shared/api/protocol';
import type {
  VfxApplyApiResult,
  VfxCheckResult,
  VfxGetResult,
  VfxListResult,
  VfxSampleParams,
  VfxSampleResult,
  VfxStepApiResult,
} from '../../../shared/api/methods-vfx';
import type {
  DocApplyResult,
  DocCheckResult,
  DocStepResult,
} from '../../../shared/api/doc-schemas';
import type {
  MaterialCreateResult,
  MaterialGetResult,
  MaterialListResult,
} from '../../../shared/api/methods-material';
import type { PostGetResult } from '../../../shared/api/methods-post';
import type { EditorDiagnostic } from '../editor/diagnostics';
import type { EngineStatus } from '../engine/status';
import type { ApplySample } from '../live/apply-metrics';
import type { ApplyOutcomeStatus } from '../live/apply-metrics';
import type { OrientationMode } from '../stage3/camera/pose-orientation';
import type { FieldAction } from '../stage3/field/keys';
import type { VfxLaneStats } from '../stage3/vfx/vfx-layer';
import type { MonitorName } from '../../../shared/monitors';
import type { MidiBinding } from '../midi/mapping';
import type { Stage3Action } from '../stage3/view/input';
import type { SceneViewSettings } from './scene-settings';
import type { SceneViewStateMessage } from '../scene-view/scene-view-parts';
import type { Stage3ViewState } from '../stage3/view/stage3-view';
import type { PanicMode } from './panic';
import type { PlayRequest, PlayTarget } from '../play/play-mode';
import type { HostStats } from './render-host';
import type { GraphDescribe } from './protocol/graph-describe';
import type { MaterialsReport } from './protocol/material-report';
import type { RenderResolutionPreset } from './render-resolution';

/** Stage-3 view input (keys already classified by the pure predicates in stage3/view/input.ts). */
export type Stage3Input =
  /** C / B / O: place cube, cycle background debug, cycle orientation mode. */
  | { kind: 'action'; action: Stage3Action }
  /**
   * Camera keys W/S/A/D/Q/E/F: the Scene view's free camera; in the Game view (C401) the live
   * Orbit camera takes A/D (yaw) and W/S (distance).
   */
  | { kind: 'cameraKey'; dolly?: number; yaw?: number; lift?: number; reframe?: true }
  /** Mouse drag on the view: pixels since the last move; `viewHeight` = canvas CSS height. */
  | {
      kind: 'drag';
      dx: number;
      dy: number;
      pan: boolean;
      viewHeight: number;
      /** G402: the right button is held (`pan` is true too): in Pilot mode that is a look drag. */
      right?: true;
    }
  /** Wheel zoom. */
  | { kind: 'wheel'; deltaY: number }
  /**
   * G401 (Pilot, Scene view only): put the scene camera's eye at `eye` looking along `forward`
   * (orbiting a point `distance` m ahead) and / or set its vertical fov (degrees). Each field is
   * optional; invalid values are ignored. The Game view ignores it.
   * G402: with `up` (the actor's local +Y in world space) the camera sits IN PLACE at that pose
   * (roll kept; look / move about its own axes, no orbit); `leave` ends that mode (the view stays).
   */
  | {
      kind: 'look';
      eye?: [number, number, number];
      forward?: [number, number, number];
      distance?: number;
      fovYDeg?: number;
      up?: [number, number, number];
      leave?: true;
    };

/**
 * G3-1b: the `vfx.*` API methods the editor calls over the engine port (`vfx.call`), with the
 * same params and results as the external API (`shared/api/methods-vfx.ts`; the output answers
 * both with the functions of `api/output/vfx.ts`).
 */
export type VfxCallMethods = {
  list: { params: Record<string, never>; result: VfxListResult };
  get: { params: { name: string }; result: VfxGetResult };
  create: { params: { name: string; from?: string }; result: { name: string; effect: unknown } };
  apply: { params: { name: string; ops: DocOp[]; label?: string }; result: VfxApplyApiResult };
  undo: { params: { name: string }; result: VfxStepApiResult };
  redo: { params: { name: string }; result: VfxStepApiResult };
  check: { params: { name: string; ops: DocOp[] }; result: VfxCheckResult };
  /** VX3b: the value table; a panel that polls passes `wait: false` (answered at once). */
  sample: { params: VfxSampleParams; result: VfxSampleResult };
  /**
   * `@render-riff/vfx` `VfxBlocksInfo` (plain JSON). Not named here: the protocol imports types
   * only from the neutral modules (decision 0030 §4 C4); the editor narrows it.
   */
  blocks: { params: Record<string, never>; result: unknown };
};
export type VfxCallMethod = keyof VfxCallMethods;
export type VfxCallRequest = {
  [M in VfxCallMethod]: { method: M; params: VfxCallMethods[M]['params'] };
}[VfxCallMethod];
/**
 * The reply of `vfx.call`: the method's result, or its API error (`code`, `message`, `data.path`)
 * as data, since a rejected engine request carries only a message.
 */
export type VfxCallReply<M extends VfxCallMethod = VfxCallMethod> =
  { ok: true; result: VfxCallMethods[M]['result'] } | { ok: false; error: ApiErrorBody };

/**
 * M3b: the project documents the editor edits over the engine port (`doc.call`): API prefix ->
 * its methods, with the same params and results as the external API (`<api>.<method>`; the output
 * answers both with the same functions, `api/output/doc-call.ts`).
 */
export type DocCallApis = {
  material: {
    list: { params: Record<string, never>; result: MaterialListResult };
    get: { params: { name: string }; result: MaterialGetResult };
    create: {
      params: {
        name: string;
        shader?: string;
        glsl?: string;
        values?: Record<string, unknown>;
      };
      result: MaterialCreateResult;
    };
    apply: { params: { name: string; ops: DocOp[]; label?: string }; result: DocApplyResult };
    undo: { params: { name: string }; result: DocStepResult };
    redo: { params: { name: string }; result: DocStepResult };
    check: { params: { name: string; ops?: DocOp[]; glsl?: string }; result: DocCheckResult };
  };
  /** M4R: what the editor asks about a post pass file (it edits none). */
  post: {
    get: { params: { name: string }; result: PostGetResult };
  };
};
export type DocApi = keyof DocCallApis;
export type DocCallMethod<A extends DocApi = DocApi> = { [K in A]: keyof DocCallApis[K] }[A];
type DocCallTypes = {
  [A in DocApi]: {
    [M in keyof DocCallApis[A]]: DocCallApis[A][M] extends { params: infer P; result: infer R }
      ? { req: { api: A; method: M; params: P }; result: R }
      : never;
  };
};
export type DocCallRequest = {
  [A in DocApi]: DocCallTypes[A][keyof DocCallTypes[A]]['req'];
}[DocApi];
/** The method's result, or its API error as data (see `VfxCallReply`). */
export type DocCallReply<R = DocCallResult> =
  { ok: true; result: R } | { ok: false; error: ApiErrorBody };
export type DocCallResult = {
  [A in DocApi]: DocCallTypes[A][keyof DocCallTypes[A]]['result'];
}[DocApi];

export type EngineCommand =
  /** Set a registry param (`<namespace>.<id>`), e.g. the HUD's lane Throttle / on-off. */
  | { type: 'param.set'; id: string; value: ParamValue }
  /**
   * A drag in the editor moves these params of project files (`material.*`, `post.*`) from now on /
   * no more, the save of its release included. Meanwhile a change of the file leaves their live
   * values alone (it may be the save of the drag before).
   */
  | { type: 'param.drag'; ids: readonly string[]; on: boolean }
  /** MIDI learn (T411, the output side owns the MIDI input): slot = learn the next CC, null = cancel. */
  | { type: 'midi.learn'; slot: number | null }
  /** Back to the default (nanoKONTROL2) mapping. */
  | { type: 'midi.resetMapping' }
  /** SC03: one raw message of the editor's virtual MIDI device (the debug keymap), fed to the output's MIDI input like a real device's. */
  | { type: 'midi.virtual'; data: number[] }
  /** Show / hide the capture debug view (a dev view drawn in the output window). */
  | { type: 'captureDebug.toggle' }
  /** Show / hide the stage-3 view (Cmd/Ctrl+Shift+C, View menu: the editor sends the new state). */
  | { type: 'stage3.setOpen'; open: boolean }
  | { type: 'stage3.orientationMode'; mode: OrientationMode }
  | { type: 'stage3.input'; input: Stage3Input }
  /** Field keys G / H. */
  | { type: 'field.action'; action: FieldAction }
  /**
   * G3-1b (VFX stack panel, number drag): write `value` to param `<module>.<param>` of every lane
   * running effect `name` whose entity does not override the param (a uniform write, no rebuild).
   * VI1c: with `lane` (an entity id running `name`) that lane alone is written, whether its entity
   * overrides the param or not. Each lane's value before the first
   * preview is kept per `client` (the editor window) and param until that client's
   * `vfx.previewEnd` (G-R1). No lane = nothing is written.
   * VI2: without `module` it is the lane's own Throttle (`param: 'throttle'`), only with `lane`.
   */
  | {
      type: 'vfx.preview';
      name: string;
      module?: string;
      param: string;
      value: number;
      client?: string;
      lane?: string;
    }
  /**
   * G3-1b: end the previews of effect `name` by `client` (of `module`.`param` only, when given);
   * `restore` writes the kept values back (Esc), else they are forgotten (the drag's apply done).
   * With `lane` it ends that lane's own previews, without it the effect-wide ones. VI2: `param`
   * without `module` = the lane's Throttle.
   */
  | {
      type: 'vfx.previewEnd';
      name: string;
      restore: boolean;
      client?: string;
      lane?: string;
      module?: string;
      param?: string;
    }
  /**
   * F5-7: the editor's Remote panel is shown (`on`) or not: while on and the remote is open, the
   * output sends `remote.state` at a low rate. Sent again on every `engine.status` (a new link).
   */
  | { type: 'remote.watch'; on: boolean }
  /** Place the free-particles cloud again in front of the phone / free camera. */
  | { type: 'free.reanchor' }
  /**
   * R416: re-seed every particle system (trigger): the free particles back to their spawn, every
   * VFX lane's particles killed (they respawn at the lane's rate).
   */
  | { type: 'particles.reset' }
  /**
   * C403 Restart (decision 0015 Q97): the output from the app-start state (time 0, particles
   * re-seeded, live values back to the scene's, runtime state cleared); answered by
   * `scene.restarted`. Settings and saved work stay; no scene reload, no undo step.
   */
  | { type: 'scene.restart' }
  /**
   * P404 (decision 0015 Q110): the editor's Play state, mirrored to the output (the editor owns
   * it, it owns the scene). `playing` false = Edit: behaviours paused (the cameras at their
   * authored pose). `restart`: run C403's restart path first (Play starts / Stop returns from the
   * app-start state: time 0, particles re-seeded, live values back to the scene's, session values
   * cleared); false on a new link (the state again, not a new start). RV02: `target` = where the
   * running world is shown (the output reports it back on a new link, `play.link`); `authored` =
   * the authored scene while playing (last-good keeps it; the mirror holds the override), so the
   * output never takes the override for the authored scene, whatever order the link sends in.
   */
  | {
      type: 'play.set';
      playing: boolean;
      restart: boolean;
      target?: PlayTarget | null;
      authored?: { name: string; scene: Scene } | null;
    }
  /**
   * P404: Play / Stop asked for on the output side (its window's keys / commands); the engine
   * service passes it on to the editor as the `play.request` event (MIDI triggers end there too).
   */
  | { type: 'play.request'; action: PlayRequest }
  /**
   * SA07: the script-driven fields marked "Keep after Stop" in the editor (`transform.t|r|s`,
   * V604: no `actor.data`; SA05c: `components.<id>.data.<key>`, or `components.<id>.data` for all
   * props of a component): a change of one is reported as `script.values` at once, not held back
   * to the 100 ms interval. The full set each time; ends with Stop / Restart.
   */
  | { type: 'script.keep'; fields: { id: string; field: string }[] }
  /**
   * TL08 (decision 0028 §9): Edit Preview on / off (the A1 transport / API toggle; the Timeline
   * panel drives it later). Off restores the authored values; it shows only in Edit.
   */
  | { type: 'timeline.preview'; on: boolean }
  /**
   * TL08 (0028 §6): play / pause a director's clock (Play, or Edit with Preview on); TL17:
   * `director` names one (default: the main director; an unknown one does nothing).
   */
  | { type: 'timeline.transport'; action: 'play' | 'pause'; director?: TimelineDirectorId }
  /**
   * CA4 (0037 §2.5, D4): the editor's Mute of a director's audio (gain 0 in the output; per
   * editor session, not in the file; the clock keeps running on the audio context). Shown back
   * in `timeline.state` `audio.muted`.
   */
  | { type: 'timeline.audioMute'; muted: boolean; director?: TimelineDirectorId }
  /** Load a 3D LUT for the grade (`<sketch>/<name>.cube`, under the sketches root); '' clears it. */
  | { type: 'grade.lut'; path: string }
  /** Render resolution preset of every view (decision 0011 #13): reallocates the targets once. */
  | { type: 'render.resolution'; preset: RenderResolutionPreset }
  /**
   * Panic action (T410, decision 0011 #15): `panic.toggle` switches a mode on, or back to `off`
   * when it is already the active one (the keys). Handled on the output side: it works with the
   * editor / stage-3 view in any state. (Picking a mode directly is `param.set panic.mode`.)
   */
  | { type: 'panic.toggle'; mode: Exclude<PanicMode, 'off'> }
  /**
   * V02: the absolute mode the UI's keys / buttons ask for (latching: a repeat or a double press
   * cannot invert it; ui/panic-request.ts). Unknown modes are ignored.
   */
  | { type: 'panic.set'; mode: PanicMode }
  /** Open / close a monitor window (T421): `game` shows the game view (SM01: no `scene` monitor). */
  | { type: 'monitor.setOpen'; monitor: MonitorName; open: boolean }
  /** Scene-view camera input (the editor's Scene view tab; same shapes as `stage3.input`). */
  | { type: 'scene.input'; input: Stage3Input }
  /**
   * SC08: the editor's Scene view tab is shown (`open`) at `width` x `height` pixels (CSS x dpr),
   * or hidden / closed. Sent on every change (size debounced) and on every new link. While open,
   * the output renders the scene view at the tab's aspect and streams it on the link's frame port.
   */
  | { type: 'sceneTab.set'; open: boolean; width: number; height: number }
  /**
   * P404 (PIE): the editor's Game view tab is shown (`open`) at `width` x `height` pixels, or
   * hidden. While open, the output streams the game picture it renders anyway on the link's Game
   * frame port (the SC08 transport). Sent on every change and on every new link.
   */
  | { type: 'gameTab.set'; open: boolean; width: number; height: number }
  /**
   * GV01 (decision 0020 + addendum): the Game view tab's size menu. `render` null = the default
   * entry (the output's frame is copied); otherwise, while the tab is open, the output renders the
   * Main Camera a second time at this size (`exact`: exactly; else this aspect within the
   * render preset) for the tab only. Sent on change and on every new link.
   */
  | {
      type: 'gameTab.preview';
      render: { width: number; height: number; exact: boolean } | null;
    }
  /** Scene view: post on / off, resolution scale, rate divisor (invalid values are ignored). */
  | { type: 'scene.settings'; settings: Partial<SceneViewSettings> }
  /**
   * SV02a (decision 0018 addendum "SV02 look and rollout"): the Scene view state only the editor knows (selection, tool,
   * hovered / dragged gizmo handle, piloted actor, gizmo settings, the picture's CSS size). Sent
   * on change only and on every new link; the output computes the Scene view's editor parts
   * (helpers, icons, gizmo) from it, its scene mirror and each frame's camera.
   */
  | { type: 'sceneView.state'; state: SceneViewStateMessage }
  /**
   * TBR3a (decision 0031 D16): the editor's selected entity ids (the window's selection, entities
   * only, in order), sent on change and on every new link, whether a Scene view tab is open or
   * not. The output computes the effective values for these (`script.values` `effective`); before
   * the first one it falls back to the Scene view state's `selected`.
   */
  | { type: 'editor.selection'; selected: string[] }
  /** `npm run measure` (VITE_RENDER_RIFF_MEASURE=N): run the scripted applies on the engine side. */
  | { type: 'dev.measure'; count: number }
  /**
   * SC01 (decision 0014 Q17): the editor owns the scene document; the output only mirrors it.
   * The whole document (both layers) on every new link (editor or output (re)loaded) and when the
   * output asks (`sceneDoc.resync`). `seq` = the editor's batch counter at the snapshot.
   * RB3: `timelines` (link / resync only) = the timeline files at the same seq, in the same
   * message, so no frame sees the seq with the old files; absent: the timeline files are kept.
   */
  | ({ type: 'sceneDoc.snapshot'; timelines?: TimelineFileEntry[] | null } & SceneSnapshot)
  /**
   * Ops applied in the editor since the last batch (edits, undo / redo, runtime changes), batch
   * number `seq` = the previous one + 1. A batch that does not follow (or does not apply) is
   * dropped and the output asks for a snapshot.
   */
  | { type: 'sceneDoc.ops'; seq: number; layer: SceneLayer; ops: SceneOp[] }
  /**
   * TB3 (decision 0029 §3): the editor's timeline documents, on the scene's seq series (the output
   * mirror accepts `sceneDoc.*` and `timelineDoc.*` batches as previous + 1; a gap asks with
   * `sceneDoc.resync`). Every file as a new batch when a file appeared or went away (RB3: a link /
   * resync carries them in `sceneDoc.snapshot.timelines`). `files` null: not known yet.
   */
  | { type: 'timelineDoc.snapshot'; seq: number; files: TimelineFileEntry[] | null }
  /** TB3: one timeline file's edit (previous + 1); not validated by the output. */
  | { type: 'timelineDoc.ops'; seq: number; name: string; ops: DocOp[] };

/** A whole scene document as the editor sends it (SC01). */
export interface SceneSnapshot {
  /** Scene name (`scenes/<name>.scene.json`). */
  name: string;
  seq: number;
  scene: Scene;
  runtime: Scene;
}

/** Reply of `function.apply` (the "applied" message). */
export interface FunctionApplied {
  id: string;
  /** Revision issued for this apply (null when queued: no runtime for the function is open). */
  revision: number | null;
  status: ApplyOutcomeStatus | 'queued';
  /** What the editor should show (empty on success); null when stale or queued. */
  diagnostics: EditorDiagnostic[] | null;
}

/** The answer of `export.ready`. */
export type ExportReady = {
  /** The Stage 3 view is open. */
  stage3: boolean;
  /** Compiles sent and not answered yet. */
  compiling: number;
  /** What is still to be read or sent to the compiler, by name. */
  pending: string[];
};

/** Request name -> { request payload, reply }. */
export interface EngineRequests {
  /** Compile + apply GLSL to an editable function (ids: editor/functions/app-functions.ts). */
  'function.apply': { req: { id: string; text: string }; res: FunctionApplied };
  /**
   * PB07 / F4R: a GLSL file whose function id is its name (SDF map, material, post pass) was renamed
   * in the Project panel: function `from` is `to` now. The engine moves what it runs for `from` (the
   * APPLIED text, saved or not) to `to` (host/file-slot-rename.ts). `moved: false` = nothing to move:
   * no applied text (a material's or post pass's file is read instead), another kind of function,
   * or an SDF map the scene still names by `from`.
   */
  'function.rename': { req: { from: string; to: string }; res: { moved: boolean } };
  /**
   * M4R: a file `materials/<id>.material.json` or `post/<id>.post.json` was renamed in the Project
   * panel (project paths): its undo steps and its live values that are not saved go on under the new
   * name (host/doc-rename.ts). Another file: nothing.
   */
  'doc.rename': { req: { from: string; to: string }; res: { steps: boolean } };
  /**
   * F6-3: the shader table of what the output runs now (key -> WGSL, from the compiles it sent)
   * and the problems that keep it from being exported (a failed latest compile, a function file
   * that differs from the applied text). `shared/export/shader-table.ts`.
   */
  'export.shaders': { req: Record<string, never>; res: ExportShaders };
  /**
   * F6-8: the rest of what an export needs from the output: the render resolution, the fixed
   * functions' default paths and bodies, the shipped effect files (`shared/export/report.ts`).
   */
  'export.settings': { req: Record<string, never>; res: ExportSettings };
  /**
   * RX1: whether every shader the open Stage 3 view needs was compiled or failed (then
   * `export.shaders` holds all of them): `stage3`, `pending` empty and `compiling` 0.
   */
  'export.ready': { req: Record<string, never>; res: ExportReady };
  /**
   * G3-1b: one `vfx.*` API method (list / get / create / apply / undo / redo / check / blocks) on
   * the output's effect documents, answered by the same functions as the external API.
   */
  'vfx.call': { req: VfxCallRequest; res: VfxCallReply };
  /** M3b: one method of a document API (`material.*`), see `DocCallApis`. */
  'doc.call': { req: DocCallRequest; res: DocCallReply };
  /**
   * G3-7 (plan g3-vfx-stack-ui "エンティティごとの値とエフェクトファイル", Q-G33 (a)): the live
   * values of effect `name`'s params on every lane (entity) running it now. The editor asks at
   * 2 Hz only while the VFX panel or the Inspector's Particles section is shown with a particles
   * entity selected. No stage-3 view / no lane: `lanes` is empty.
   */
  'vfx.live': { req: { name: string }; res: VfxLiveReply };
  /**
   * F5-R1 (review spec-1): the Remote panel recalls a `remote.json` preset (remote/preset.ts):
   * live writes of the layout's params; `ok: false` names the presets there are.
   */
  'remote.preset': { req: { name: string }; res: RemotePresetReply };
  /** Respawn the shader compiler (after it gave up). */
  'compiler.restart': { req: Record<string, never>; res: { ok: true } };
  /**
   * D401 Frame Debugger: record ONE frame of the game view on the output side (render-graph
   * capture.ts) and reply with it; the snapshot buffers travel in the reply's transfer list
   * (transport `withTransfer`). Rejects when nothing renders (no game view) within the timeout.
   */
  'frameDebugger.capture': { req: FrameCaptureRequest; res: GraphCapture };
  /**
   * F3 Render graph view: the output's graph with every registered view, why each view skips a
   * pass, and the shader source per pass (`describeGraphRenderHost`; DTO in `protocol/graph-describe.ts`). Built only when asked (the
   * panel asks while visible); null before the GPU device exists.
   */
  'graph.describe': { req: Record<string, never>; res: GraphDescribe | null };
  /**
   * RV02 (P404): asked by the editor on every new link BEFORE it sends its scene / Play state:
   * the Play state the output runs in. An editor that reloaded (or crashed) while the output
   * plays adopts it (the output stays in Play, the override and runtime layer come back to the
   * editor) instead of silently dropping the output to Edit.
   */
  'play.link': { req: Record<string, never>; res: PlayLinkState };
  /**
   * TL08 (0028 §6): `timeline.state` of the main director now; TL17: of `director` (its
   * `director` is null when the scene has no such enabled director).
   */
  'timeline.state': { req: { director?: TimelineDirectorId }; res: TimelineState };
  /**
   * TL08 (0028 §6): seek the main director (one of `tick` / `frame` / `seconds`; in Edit the
   * playhead moves even without Preview). Answers after the frame that evaluated it (its `seq`).
   */
  'timeline.seek': { req: TimelineSeekTarget; res: TimelineState };
  /**
   * TB7b (decision 0029 §6, X1): the params the output (the backend) declares now: the host post
   * chain, `panic.*` and, while the stage-3 view is open, its registry. The Timeline panel's
   * `+ Track` param picker lists them; a param track naming none of them shows as unsupported.
   */
  'params.declared': { req: Record<string, never>; res: { params: DeclaredParam[] } };
  /**
   * RB2 (decision 0029 D2): the entities with these ids as the output renders them now (the
   * effective scene: authored + the scripts' patch + the timeline layer; null: not there). The
   * Timeline panel's `+ Key` in Play takes the live value of a channel without keys from them.
   */
  'scene.liveEntities': { req: { ids: string[] }; res: { entities: (Entity | null)[] } };
}

/**
 * G3-7: `vfx.live`. Entity id -> its lane's module params: the declarations (`<module>.<param>`,
 * the lane param set's; `default` = the authored value: the entity's override, else the effect
 * file's) and the live values (the value under any timeline hold, `liveParamValue`: what "Write
 * live value to file" writes). VI2: `held` = the values a timeline shows over them now;
 * `throttle` = the lane's own Throttle, apart because it is not part of the effect file.
 */
export interface VfxLiveReply {
  lanes: Record<string, VfxLiveLane>;
}

export interface VfxLiveLane {
  decls: ParamDecl[];
  values: Record<string, ParamValue>;
  /** Param id -> the value shown while a timeline holds it (absent: nothing is held). */
  held?: Record<string, ParamValue>;
  throttle?: VfxLiveThrottle;
}

/** `value` under any timeline hold, `default` = the entity's saved Throttle (0 without one). */
export type VfxLiveThrottle = { value: number; default: number; held?: number };

/** TB7b: one declared param (`params.declared`). */
export interface DeclaredParam {
  /** Global id (`<namespace>.<id>`). */
  id: string;
  type: 'float' | 'int' | 'bool' | 'enum' | 'color' | 'vec2' | 'vec3';
  /** Numeric bounds (null: none / not numeric). */
  range: { min?: number; max?: number } | null;
  /** Channels of a vector param (vec2 2, vec3 / color 3); 0 = a single value. */
  tuple: number;
  /** A `vec3` whose shader declares it `"ui": "color"`: linear r g b. */
  ui?: 'color';
  /** Enum options. */
  options?: string[];
  /** The current value (D2: the value a new key takes when the track has no key yet). */
  value: ParamValue;
  /** VM1: a MIDI slot can drive it (absent: no). */
  midi?: true;
  /** FU3: a second id of this param (kept for the tracks that name it; not offered to pick). */
  aliasOf?: string;
}

/** TL08: `timeline.state` (0028 §6). */
export interface TimelineState {
  /** The main director (null: none in the scene). */
  director: { entity: string; component: string; timeline: string } | null;
  /** The playhead (ticks). */
  tick: number;
  /** Display frames (unrounded). */
  frame: number;
  seconds: number;
  playing: boolean;
  /** Edit Preview is on (it shows only in Edit). */
  previewing: boolean;
  /** The scene seq (`scene.get` / `capture` `afterSeq`) of the last frame that evaluated it. */
  seq: number | null;
  /** CA4 (0037 §3.14): what drives its clock (absent: an output from before slice C). */
  clock?: TimelineClockKind;
  /** CA4 (0037 §3.9): its audio's state (absent = `none`). */
  audio?: TimelineAudioStatus;
  /** CA4 (0037 §3.14): wall clock (ms) of its last evaluation, ahead by the audio hold (0: never). */
  evalAt?: number;
}

/** TB4: one director in the `timeline.state` event. */
export interface TimelineDirectorState {
  entity: string;
  component: string;
  /** The director's `timeline` file name ("" = none). */
  timeline: string;
  /** The playhead (ticks) when the event was made. */
  tick: number;
  /** Its clock advances now (Play, or Edit Preview and not paused / ended). */
  playing: boolean;
  wrap: 'loop' | 'hold' | 'stop';
  /** Ticks; 0 when its timeline is unknown. */
  duration: number;
  /** Ticks per second; 0 when its timeline is unknown. */
  tickResolution: number;
  /**
   * CA1 (0037 §3.14): what drives its clock: the timeline's audio (the context time) or the
   * accumulated host time. Absent = `accumulated` (an output from before slice C).
   */
  clock?: TimelineClockKind;
  /** CA1 (0037 §3.9, §3.14): the timeline audio's state (absent = `none`). */
  audio?: TimelineAudioStatus;
  /**
   * CA1 (0037 §3.14): wall clock (ms, as `at`) of this director's last evaluation; the editor
   * interpolates its playhead from it (during the audio hold it lies ahead by the hold).
   */
  evalAt?: number;
}

/** CA1 (0037 §3.14): `clock` of a director in `timeline.state`. */
export type TimelineClockKind = 'audio' | 'accumulated';

/**
 * CA1 (0037 §3.9, §3.12): the timeline audio of a director. `none`: no audio; `loading`: being
 * decoded; `ready`: sounding; `silent`: running with no sound (background mode, `sinkId none`);
 * `fallback`: cannot sound (decode failed, file missing, context suspended), the clock runs
 * accumulated. `reason` says why (Console text) for `silent` / `fallback`.
 */
export type TimelineAudioStatus = {
  state: 'none' | 'loading' | 'ready' | 'silent' | 'fallback';
  reason?: string;
  /** CA4 (D4): the editor muted it (`timeline.audioMute`); absent = not muted. */
  muted?: boolean;
};

/**
 * TB4 (0029 §5): pushed to the editor on every change (preview, transport, seek, directors,
 * Play / Stop) and every 250 ms while a clock runs; nothing while idle. The editor interpolates
 * the playhead from `at` and computes wrap / hold itself.
 */
export interface TimelineStateEvent {
  /** Edit Preview is on. */
  previewing: boolean;
  /** Some director's clock advances now. */
  playing: boolean;
  /** The scene seq of the last frame that evaluated the timeline. */
  seq: number | null;
  /** Wall clock (ms): `performance.timeOrigin + performance.now()` when the event was made. */
  at: number;
  /** The enabled directors in scene order ([0] is the main director). */
  directors: TimelineDirectorState[];
}

/** TL08: where `timeline.seek` goes (the first of `tick`, `frame`, `seconds` given). */
export interface TimelineSeekTarget {
  tick?: number;
  frame?: number;
  seconds?: number;
  /** TL17: the director to seek (default: the main director). */
  director?: TimelineDirectorId;
  /**
   * CA1 (0037 §3.8): a scrub step from the panel (`true` per frame while dragging; `false` on
   * release). While scrubbing the output holds the tick (no audio, no events); the release
   * resumes the previous playing state, armed at the last tick. Absent = a one-shot seek.
   */
  scrub?: boolean;
}

/** TL17: a `timelineDirector` component (entity id + component id), as `timeline.state.director` names it. */
export interface TimelineDirectorId {
  entity: string;
  component: string;
}

/** RV02: the output's Play state on a new editor link (`play.link`). */
export interface PlayLinkState {
  playing: boolean;
  /** Where it is shown (null in Edit, or unknown). */
  target: PlayTarget | null;
  /** This output page had an editor linked before this link (the editor reloaded / crashed). */
  relinked: boolean;
  /** While playing: the scene it renders (the Play override) and its runtime layer. */
  scene: { name: string; scene: Scene; runtime: Scene } | null;
}

/** D401: what to capture (default: every pass, snapshots at ~480 rows). */
export interface FrameCaptureRequest {
  /** "Full size": only this target after this pass, at full resolution. */
  only?: { pass: string; resource: string };
}
export type EngineRequestType = keyof EngineRequests;

/** Monitor windows + scene view settings (engine-side truth, sent on every change). */
export interface MonitorState {
  open: Record<MonitorName, boolean>;
  scene: SceneViewSettings;
}

/** Stage-3 part of the HUD tick (null when the view is closed). */
export interface Stage3Hud {
  state: Stage3ViewState;
  lanes: VfxLaneStats[];
  /** FU3: the running lane `vfx.free-particles.*` leads to (null: none runs). */
  freeLane: string | null;
  field: { pass: FieldStats; debug: { timing: string; ms: number | null; view: string } } | null;
  /** Current values of the HUD's params (lane throttles, `field.enabled`), by global id. */
  params: Record<string, ParamValue>;
}

/**
 * The last-good restore at start (R401): `none` (nothing to restore), `restoring` (the saved
 * sources were applied, waiting for a run of good frames), `restored`, or `skipped` (the previous
 * start did not survive its restore: started without the saved sources, `skipped` = their ids).
 */
export type LastGoodRestoreState = 'none' | 'restoring' | 'restored' | 'skipped';

export interface EngineHud {
  fps: number;
  frames: number;
  particleCount: number;
  computeRevision: number | null;
  host: HostStats;
  /** Post chain params by global id (`bloom.*`, `tonemap.*`, `grade.*`, `fullpass.*`) + `grade.lut.path` / `grade.lut.error`. */
  post: Record<string, ParamValue>;
  /** M3c: the params a timeline track holds now, by global id (absent: none). */
  held?: string[];
  lastGood: { state: LastGoodRestoreState; skipped: string[] };
  /**
   * R416: re-seed readbacks of the free particles that found particles re-seeded (non-finite or
   * beyond the bound), cumulative. The VFX lanes count theirs in `Stage3Hud.lanes[].reseeded`.
   */
  reseeds: number;
}

/** The output side's MIDI input (T411): what the editor's MIDI panel shows. */
export interface MidiStateEvent {
  status: 'idle' | 'ready' | 'unavailable' | 'disabled';
  devices: { id: string; name: string }[];
  mapping: (MidiBinding | null)[];
  learning: number | null;
  slots: number[];
}

/**
 * SC04: a warning the script API raised in the output window (render-riff/vfx `burst` no-ops,
 * reserved hooks): the editor's Console shows it. Once per target / type is the raiser's job.
 */
export type ScriptWarnEvent = { message: string };

/** SA03: what `script.error` carries (the runner's report without the thrown value). */
export type ScriptErrorEvent =
  | {
      kind: 'component';
      /** The component type id. */
      componentType: string;
      entity: string;
      entityName: string;
      component: string;
      stage: string;
      /** CA3: stage `event`: the marker's event name. */
      event?: string;
      message: string;
      /** RV02: the script file (project-relative) and 1-based line, when known. */
      file?: string;
      line?: number;
      /** SB02: the 1-based source column (the specifier rewrites' column shift undone). */
      col?: number;
    }
  | {
      kind: 'system';
      module: string;
      stage: string;
      order: string;
      message: string;
      file?: string;
      line?: number;
      col?: number;
    };

/** SB02: a component type a project script defines, with what the inspector needs (SB03). */
export type ScriptComponentSchema = {
  id: string;
  /** The project-relative script that exports it (`scripts/spin.ts`). */
  file: string;
  /** The export's name (`Spin`). */
  exportName: string;
  props: PropMeta[];
  /**
   * CA1 (0037 §5.2): the names of its `defineComponent({events})` handlers (marker event names).
   * Absent = none (an output from before slice C).
   */
  events?: string[];
};

/**
 * SB02 (decision 0022 E): the project scripts as the output window loaded them. `generation` =
 * the loaded generation (0: none yet), `loading` while one loads, `changed` = a script was saved
 * during Play (nothing changes until Restart / the next Play: "changed: Restart to apply").
 * `components` = the props schema of every loaded component type (also from an Edit save, which
 * re-imports for this only), `diagnostics` = the load problems of that generation (Console +
 * `diagnostics.get` stage `Script`). Sent on every change and on every new editor link.
 */
export type ScriptsStateEvent = {
  generation: number;
  loading: boolean;
  changed: boolean;
  components: ScriptComponentSchema[];
  diagnostics: ScriptDiagnostic[];
  /** SB04: info lines main wants in the Console once (e.g. the `.gitignore` hint). */
  notes?: string[];
  /**
   * SC04: every registered module with its state (decision 0022 D), as of the last load: the
   * editor's module list and the inactive look of a disabled plugin's components.
   */
  modules?: ModuleInfo[];
};

/**
 * SA04: the fields the scripts' override patch holds (output-local, decision 0022 C), per entity:
 * `transform.t|r|s`, SA05c `components.<id>.data.<key>`. Sent when the set
 * changes (never per frame: no values), on every new editor link and after Stop / Restart (empty).
 */
export type ScriptOverridesEvent = {
  entities: { id: string; fields: string[] }[];
  /**
   * TL11 (decision 0028 §5): the fields the timeline layer holds now ("Driven by timeline": the
   * inspector rows and gizmo tools are read-only, `scene.apply` refuses them), in Play and in Edit
   * Preview. Absent = none. Same change-only rule as `entities`.
   */
  timeline?: { id: string; fields: string[] }[];
};

/**
 * RR3 (perf L3): the scripts' override patch as a FRAME carries it: a deep read-only copy taken
 * once per patch revision (`scripts.framePatch()`, the only maker), attached to every frame of
 * that revision without a copy. The brand keeps a provider from handing a live (mutable) patch to
 * the frame path: the type can only come from `framePatch`.
 * Type-only (protocol.ts holds no value declarations): the brand is a string-keyed property.
 */
export type FramePatch = DeepReadonly<OverridePatch> & { readonly __frameSnapshot: true };

type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

/**
 * TBR2 (decision 0031 D16, shared contract): director (`directorStampKey`: `<entity>\0<component>`)
 * -> the tick its timeline was evaluated at for the payload that carries the stamp.
 */
export type EffectiveStamp = { readonly [director: string]: number };

/**
 * TBR2 (decision 0031 D16): the selected entities' timeline-held fields as the picture shows them
 * (host/effective-values.ts), stamped with the ticks they belong to. Plain data (renderer-neutral).
 */
export type EffectiveValues = {
  /** Selected entity id -> its timeline-held fields' effective values (may be empty). */
  readonly held: OverridePatch;
  readonly stamp: EffectiveStamp;
};

/**
 * SA04b (decision 0023): the effective values of the overridden fields (the patch, plain JSON),
 * for the inspector's read-only rows. Sent when they changed, at most every 100 ms, an empty
 * patch at once after Stop / Restart, and on every new editor link.
 */
export type ScriptValuesEvent = {
  patch: OverridePatch;
  /**
   * TBR2 (decision 0031 D16): the selected entities' timeline-held fields as rendered, stamped
   * `{director: tick}` (Play and Edit Preview; absent when nothing is selected or the timeline
   * does not evaluate). Same throttle as `patch`.
   */
  effective?: EffectiveValues;
};

/** F5-R1: what a Mac-side recall of a `remote.json` preset did (remote/preset.ts). */
export type RemotePresetReply =
  | { ok: true; name: string; written: string[]; warnings: string[] }
  | { ok: false; message: string };

/** F5-7: the iPhone remote's last input (the Remote panel's "Last input" and latency). */
export type RemoteLastInput = {
  /** Mac clock (ms since epoch) when the output ran it. */
  at: number;
  /** The touch time on the phone (device clock, ms since epoch: `remoteInput.t`). */
  t: number;
  /** What it did: the first written param (`+n` more), the pressed trigger or the action. */
  what: string;
};

/**
 * F5-3b / F5-7: the output's iPhone remote (host/engine-service/remote.ts `status()`), the payload
 * of `remote.state`.
 */
export type RemoteStateEvent = {
  /** A phone has the remote open (and the output holds the frame port). */
  open: boolean;
  /** The surface's rev (0 before the first one). */
  rev: number;
  /** Inputs run. */
  inputs: number;
  /** Inputs dropped while closed / before the surface. */
  dropped: number;
  /** Inputs for an old rev (or for param sets a Restart / script reload just replaced). */
  stale: number;
  /** Inputs over the rate cap (writes held, presses / actions dropped), since the output started. */
  limited: number;
  /** The same, since the remote was last opened (0 while closed): the header chip's "limited". */
  limitedOpen: number;
  /** F5-R1: Mac -> phone messages the port did not take (values are sent again on the next tick). */
  unsent: number;
  /**
   * Why controls of the layout are disabled, why the newest remote.json was not used, a layout
   * that could not be read, a surface part over the size cap. Kept while the remote is closed.
   */
  problems: string[];
  /** F5-R1: the layout's preset names (`remote.json` `presets`; the Remote panel recalls them). */
  presets: string[];
  lastInput: RemoteLastInput | null;
};

export type EngineEvent =
  /** Engine lifecycle (status line). */
  | { type: 'engine.status'; status: EngineStatus }
  /** 4 Hz HUD snapshot: engine stats + the stage-3 view's state and lane / field stats. */
  | { type: 'hud.tick'; engine: EngineHud; stage3: Stage3Hud | null }
  /** Diagnostics of one editable function changed (also from applies the UI did not start). */
  | { type: 'function.diagnostics'; id: string; diagnostics: EditorDiagnostic[] }
  /** The stage-1 apply timing ring changed (operator panel readout). */
  | { type: 'apply.metrics'; samples: ApplySample[] }
  /** The stage-3 view opened / closed (engine-side truth; the UI shows its surface while open). */
  | { type: 'stage3.open'; open: boolean }
  /** A monitor window opened / closed (also by its own close button) or the scene settings changed. */
  | ({ type: 'monitor.state' } & MonitorState)
  /** MIDI devices / mapping / learn state / slot values (on change; slot values at most ~30 Hz). */
  | ({ type: 'midi.state' } & MidiStateEvent)
  /**
   * F5-7: the iPhone remote's state (engine-service/remote-status.ts): on a change of what the
   * header chip shows (open, layout problems, inputs limited) and on each editor link; while the
   * editor watches (`remote.watch`, the Remote panel is shown) and the remote is open, every
   * `REMOTE_STATE_MS` too. Nothing while the remote is closed and unchanged (A8).
   */
  | ({ type: 'remote.state' } & RemoteStateEvent)
  /**
   * The source of every editable function that is live on the output side (applied, or restored
   * from last-good at start), by function id. Sent to every window that connects (an editor that
   * (re)loads gets the running code back) and after the last-good restore.
   */
  | { type: 'sources.current'; sources: Record<string, string> }
  /**
   * M2c / M2b-3: the materials in use, the GLSL files (names inside `materials/`) they name, and
   * the project's material files: on a change and to every window that connects. The editor lists a
   * function `material.<name>` for each GLSL file, and shows a mesh's values from its material.
   */
  | ({ type: 'material.files' } & MaterialsReport)
  /** G5P3: the same for the GLSL files (names inside `post/`) the post passes name: `post.<name>`. */
  | { type: 'post.files'; files: string[] }
  /**
   * G3-1b: effect `name` finished a change (apply / undo / redo / create / a file changed outside
   * the app), after its lanes were rebuilt: `vfx.get` already has the new `build`. `rev` = the
   * documents' change counter.
   */
  | { type: 'vfx.changed'; name: string; rev: number }
  /**
   * M3b: document `name` of `api` changed: an apply / undo / redo / create that finished (so
   * `<api>.get` has its `build`), its file changed, created, deleted or renamed (the old and the new
   * name) outside the app, or the GLSL file it names. Read it again. `rev` = the change counter of the api.
   */
  | { type: 'doc.changed'; api: DocApi; name: string; rev: number }
  /** The capture debug view is shown in the output window. */
  | { type: 'captureDebug.open'; open: boolean }
  /** SC01: the output's scene mirror lost the sequence (`seq` = its last batch): send a snapshot. */
  | { type: 'sceneDoc.resync'; seq: number | null }
  /**
   * C403: the output restarted (`scene.restart` from a key / the palette / the header / MIDI). The
   * editor empties its runtime layer (behaviour-created entities), which reaches the mirror as
   * ordinary runtime-layer ops.
   */
  | { type: 'scene.restarted' }
  /**
   * P404: Play / Stop / Restart asked for on the output side (a MIDI trigger, the output window's
   * keys, `scene.restart` there): the editor runs it through its Play state machine.
   */
  | { type: 'play.request'; action: PlayRequest }
  /**
   * RV04 (decision 0015 C401 "Commands (keys, buttons, MIDI)"): a MIDI trigger `camera.next` /
   * `camera.previous` fired on the output side; the editor owns the scene, so it runs the
   * command of the same name (one Live scene edit).
   */
  | { type: 'camera.request'; action: 'next' | 'previous' }
  /** P404: the Play state the output runs in (after every `play.set`). */
  | { type: 'play.state'; playing: boolean }
  /**
   * SA03 (decision 0022 E): a script threw on the output side; the runner disabled that component
   * instance (or skipped that module system) until Restart. The editor's Console shows it.
   */
  | ({ type: 'script.error' } & ScriptErrorEvent)
  | ({ type: 'script.warn' } & ScriptWarnEvent)
  /** SA04: the overridden fields changed (the inspector's "Driven by script"). */
  | ({ type: 'script.overrides' } & ScriptOverridesEvent)
  /** TB4 (decision 0029 §5): the timeline runtime's state, pushed on change and every 250 ms while a clock runs. */
  | ({ type: 'timeline.state' } & TimelineStateEvent)
  /** SA04b: the effective values of the overridden fields (the inspector's read-only rows). */
  | ({ type: 'script.values' } & ScriptValuesEvent)
  /** SB02: the project scripts loaded / changed / failed to load (Console, diagnostics, Play bar). */
  | ({ type: 'scripts.state' } & ScriptsStateEvent);
export type EngineEventType = EngineEvent['type'];
export type EventOf<T extends EngineEventType> = Extract<EngineEvent, { type: T }>;
export type CommandOf<T extends EngineCommand['type']> = Extract<EngineCommand, { type: T }>;

/** What crosses the transport (one FIFO per direction). */
export type Envelope =
  | { kind: 'command'; msg: EngineCommand }
  | { kind: 'request'; id: number; type: EngineRequestType; req: unknown }
  | { kind: 'response'; id: number; ok: true; res: unknown }
  | { kind: 'response'; id: number; ok: false; error: string }
  | { kind: 'event'; msg: EngineEvent };
