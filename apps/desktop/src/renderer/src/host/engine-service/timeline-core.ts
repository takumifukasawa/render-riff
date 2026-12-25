/**
 * TL08 / TL17 (decision 0028 §5 / §6 / §8 / §9): the timeline runtime's decisions, plain data +
 * functions with no window / endpoint / host in reach (the wiring is ./timeline.ts). Every enabled
 * `timelineDirector` is evaluated with its own clock, binding and timeline layer; the layers stack
 * in scene order (a later director on top; a field two directors write warns once at bind). The
 * MAIN director (the first enabled one in scene order) drives `ctx.timeline`, `onTimeline` /
 * `onSeek` and the shader clock. Each director's clock is kept across Play / Stop / Restart / seek
 * / Edit Preview and writes each frame's values into its layer.
 *
 * - Play: every clock starts at tick 0 (`playOnAwake` false: paused at 0); Restart goes back to 0;
 *   Stop drops the clocks (the runner clears the layers). `wrap: stop` at the end clears that
 *   director's layer.
 * - Edit Preview (every director): a paused clock at that director's Edit playhead (kept across
 *   Play and toggles); the transport may play / pause / seek it. Off drops the clocks.
 * - A seek between frames returns the clock (the main director's goes to the runner's `onSeek`,
 *   once); the frame that evaluates it reports no seek, and a loop wrap is not a seek.
 * - A new timeline snapshot, a scene change or a director change rebinds that director; a
 *   renamed `timeline` restarts only its clock at 0; a director disabled / removed drops only its
 *   layer and clock. Missing / bad files and bind problems warn once each (until the next
 *   snapshot) and never throw.
 * - TL18: param tracks write through the param write port (./timeline-params.ts): each evaluated
 *   director's param slots in scene order (a later director wins), committed after the frame;
 *   Stop / Preview off release every hold (the params show their base).
 * - CA1 (0037 §3.4, §6.1): each director's clock is stepped through `core.clockSource` (default:
 *   the accumulated clock; the audio clock replaces it), and in Play every frame fills the reused
 *   `fired` list (`timelineCoreFired`) with the markers its pass covered, per director in scene
 *   order, independent of the main clock.
 */
import {
  bindTimeline,
  changedEasingNames,
  createTimelineClock,
  createTimelineOutput,
  evalBoundTimeline,
  markerPassRange,
  passOrderKey,
  restartTimelineClock,
  seekTimelineClock,
  setTimelineClockPlaying,
  stepTimelineClock,
  timelineFieldKey,
  timelineParamKey,
  type BoundTimeline,
  type BoundTrackClip,
  type BoundTrackCurve,
  type ParamCurve,
  type PropertyCurve,
  type TimelineAsset,
  type TimelineBindingSource,
  type TimelineFieldSlot,
  type TimelineMarker,
  type TimelineTrack,
  type TimelineClock,
  type TimelineOutput,
  type TimelineWrap,
  trackUsesEasings,
} from '@render-riff/timeline';
import {
  applyTimelineOutput,
  bindTimelineLayer,
  clearTimelineLayer,
  componentEnabled,
  createTimelineLayer,
  sceneRegistry,
  setTimelineStackLayers,
  TIMELINE_DIRECTOR_COMPONENT,
  timelineDirectorPlayOnAwake,
  timelineDirectorWrap,
  type JsonObject,
  type Scene,
  type ScriptTimeline,
  type TimelineLayer,
  type TimelineStack,
} from '@render-riff/scene';
import type { TimelineFileEntry, TimelineSnapshot } from '../../../../shared/timeline-files';
import {
  beginTimelineParams,
  commitTimelineParams,
  gatherTimelineParams,
  releaseTimelineParams,
  unpauseTimelineParams,
  type TimelineParamPort,
} from './timeline-params';
import type {
  TimelineAudioStatus,
  TimelineClockKind,
  TimelineDirectorId,
  TimelineState,
} from '../protocol';
import {
  directorStampKey,
  selectionStampKey,
  STAMP_SEQ_KEY,
  type EffectiveStamp,
} from '../effective-values';

export type { TimelineDirectorId, TimelineState };

/** A `timelineDirector` component of the scene. */
export type TimelineDirectorRef = {
  readonly entity: string;
  readonly component: string;
  readonly data: JsonObject;
};

/**
 * CA1 (0037 §3.4): steps director `d`'s clock (`d.clock`, non-null when called) for one frame of
 * host `dt` seconds. The default is the accumulated clock (`stepTimelineClock`, 0.1 s clamp); the
 * audio clock computes its own `dt` and steps with `{clamp: false}`.
 */
export type TimelineClockSource = (d: TimelineDirectorRun, dt: number) => void;

export const accumulatedClockSource: TimelineClockSource = (d, dt) =>
  stepTimelineClock(d.clock!, dt);

/**
 * CA1 (0037 §6.1, §6.3): one marker the last Play frame passed. Entries are reused objects; read
 * them before the next frame. `arg` is the marker's own value (clone it per call).
 */
export type TimelineFiredEvent = {
  /** The director (its run: entity + component ids). */
  director: TimelineDirectorRun;
  /** The marker's tick and the same in seconds. */
  tick: number;
  time: number;
  /** The resolved entity id of the track's binding. */
  entity: string;
  event: string;
  arg: unknown;
  /** The event track and the marker (for warnings and error reports). */
  trackId: string;
  markerId: string;
};

/** A director's event track with a resolved binding (made once per binding). */
type BoundEventTrack = {
  readonly trackId: string;
  readonly entity: string;
  readonly markers: readonly TimelineMarker[];
};

/** One enabled director's runtime: its clock, binding and timeline layer. */
export type TimelineDirectorRun = {
  readonly entity: string;
  readonly component: string;
  /** The component's data in the scene last seen. */
  data: JsonObject;
  /** Its own layer in the runner's stack (0028 §5: one per director, scene order). */
  readonly layer: TimelineLayer;
  /** The director's `timeline` the clock belongs to. */
  timelineName: string;
  asset: TimelineAsset | null;
  bound: BoundTimeline | null;
  /** The inputs of `bound` (rebind when one changes). */
  bindScene: Scene | null;
  bindAsset: TimelineAsset | null;
  /** M2b-3: the materials' revision at the bind (declared params have their type from there). */
  bindMaterials: number;
  out: TimelineOutput | null;
  clock: TimelineClock | null;
  /** The layer was cleared by `wrap: stop` (not filled again until the clock moves back). */
  stopCleared: boolean;
  /** The Edit Preview playhead (ticks). */
  editTick: number;
  /** RF1: a seek in Play before its clock exists: the clock starts there (ticks), else null. */
  playSeek: number | null;
  /** RF4: the Play clock started at a `playSeek`: its first frame reports a seek (onSeek once). */
  startSeeked: boolean;
  /**
   * TBR2 (0031 D16): the tick the last evaluating frame evaluated this director at (its layer
   * shows that tick); null: not evaluated in it (no clock / binding, Stop, Preview off).
   */
  evalTick: number | null;
  /** RR3: `directorStampKey` of this director, made once. */
  stampKey: string;
  /** Reused `ctx.timeline` value (no allocation per frame). */
  readonly scriptClock: { -readonly [K in keyof ScriptTimeline]: ScriptTimeline[K] };
  /** CA1: the event tracks of `eventsOf` with a resolved binding. */
  events: readonly BoundEventTrack[];
  eventsOf: BoundTimeline | null;
  /** CA4 (0037 §3.14): what stepped its clock last (`timeline-audio.ts` sets it). */
  clockKind: TimelineClockKind;
  /** CA4 (0037 §3.9): its audio's state (a new object on every change; `timeline-audio.ts`). */
  audio: TimelineAudioStatus;
  /** CA4 (0037 §3.3): the audio hold left after the last evaluation (ms; 0: none). */
  holdMs: number;
  /** CA4 (0037 §3.14): wall clock (ms) of its last evaluation plus `holdMs` (0: never). */
  evalAt: number;
  /** D4 (0037 §2.5): the editor muted its audio (`timeline-audio.ts` sets it). */
  muted: boolean;
};

/** F3: a dropped clock (Stop, Preview off): no evaluation time, the clock kind is the default. */
function dropClockState(d: TimelineDirectorRun): void {
  d.evalAt = 0;
  d.clockKind = 'accumulated';
}

/** CA4: the audio state of a director with no audio (shared, never mutated). */
export const NO_TIMELINE_AUDIO: TimelineAudioStatus = Object.freeze({ state: 'none' });

export type TimelineCore = {
  /** The runner's layer stack: one layer per enabled director, in scene order. */
  readonly stack: TimelineStack;
  readonly warn: (message: string) => void;
  /** `warn` once per message (made once: the per-frame param commit passes it, no closure per frame). */
  readonly warnOnce: (message: string) => void;
  /** Warnings given since the last snapshot (each once). */
  readonly warned: Set<string>;
  snapshotSeq: number;
  /**
   * TB3: the files are known (a snapshot came: main's in tests, the editor's mirror in the app).
   * Before, a director's timeline is not looked up and nothing warns.
   */
  filesKnown: boolean;
  readonly files: Map<string, TimelineFileEntry>;
  /** Play (the editor's state) vs Edit. */
  playing: boolean;
  preview: boolean;
  /** The enabled directors in scene order; [0] is the main director. */
  directors: TimelineDirectorRun[];
  /**
   * TF1 (0037 §2.5): the muted directors that are not in `directors` now (disabled, removed), by
   * `directorKey`: Mute lasts for the editor session, a director that comes back is still muted.
   */
  readonly mutedAway: Set<string>;
  /** The open scene's name (null: none from the editor yet); another one forgets the mutes. */
  sceneName: string | null;
  /** A binding or the director list changed: look for fields two directors write (once). */
  conflictsDirty: boolean;
  /** RF1: Play / Preview on since the last evaluating frame (the layer is not applied yet). */
  starting: boolean;
  /** Seq of the last frame that evaluated. */
  seq: number | null;
  /** RR3 / RR4: the mirror batch seq (else `snapshotSeq`) the last evaluating frame built from. */
  evalSnapshotSeq: number;
  /** RR3: the last stamp handed out, its key count and the selection key it was made for. */
  stampOut: EffectiveStamp | null;
  stampCount: number;
  stampSelected: string | null;
  stampSelectedKey: string | null;
  /** Frames evaluated (a seek's answer waits for the next one). */
  frames: number;
  /** TL18: the param write port (null: param tracks write nothing). */
  readonly params: TimelineParamPort | null;
  /** CA1 (0037 §3.4): steps each director's clock; the audio clock (CA4) installs its own. */
  clockSource: TimelineClockSource;
  /** CA1 (0037 §6.1): the markers the last Play frame passed (reused; `timelineCoreFired`). */
  readonly fired: TimelineFiredEvent[];
  /** Entries of `fired`, kept for reuse. */
  readonly firedPool: TimelineFiredEvent[];
};

export function createTimelineCore(
  stack: TimelineStack,
  warn: (message: string) => void,
  params: TimelineParamPort | null = null,
  clockSource: TimelineClockSource = accumulatedClockSource,
): TimelineCore {
  const core: TimelineCore = {
    stack,
    warn,
    warnOnce: (message) => warnOnce(core, message),
    warned: new Set(),
    snapshotSeq: 0,
    filesKnown: false,
    files: new Map(),
    playing: false,
    preview: false,
    directors: [],
    mutedAway: new Set(),
    sceneName: null,
    conflictsDirty: false,
    starting: false,
    seq: null,
    evalSnapshotSeq: 0,
    stampOut: null,
    stampCount: 0,
    stampSelected: null,
    stampSelectedKey: null,
    frames: 0,
    params,
    clockSource,
    fired: [],
    firedPool: [],
  };
  return core;
}

function createDirectorRun(
  entity: string,
  component: string,
  data: JsonObject,
): TimelineDirectorRun {
  return {
    entity,
    component,
    data,
    layer: createTimelineLayer(),
    timelineName: directorTimeline(data),
    asset: null,
    bound: null,
    bindScene: null,
    bindAsset: null,
    bindMaterials: 0,
    out: null,
    clock: null,
    stopCleared: false,
    editTick: 0,
    playSeek: null,
    startSeeked: false,
    evalTick: null,
    stampKey: directorStampKey({ entity, component }),
    scriptClock: { time: 0, frame: 0, tick: 0, dt: 0, playing: false },
    events: [],
    eventsOf: null,
    clockKind: 'accumulated',
    audio: NO_TIMELINE_AUDIO,
    holdMs: 0,
    evalAt: 0,
    muted: false,
  };
}

const warnOnce = (core: TimelineCore, message: string): void => {
  if (core.warned.has(message)) return;
  core.warned.add(message);
  core.warn(message);
};

/** The enabled directors of `scene` in scene order (the first is the main director; 0028 §6). */
export function findTimelineDirectors(scene: Scene): TimelineDirectorRef[] {
  const out: TimelineDirectorRef[] = [];
  for (const e of scene.entities)
    for (const c of e.components)
      if (c.type === TIMELINE_DIRECTOR_COMPONENT && componentEnabled(c.data))
        out.push({ entity: e.id, component: c.id, data: c.data });
  return out;
}

/** A new snapshot of the project's timeline files (an older `seq` is dropped: false). */
export function setTimelineSnapshot(core: TimelineCore, snap: TimelineSnapshot): boolean {
  if (snap.seq <= core.snapshotSeq) return false;
  core.snapshotSeq = snap.seq;
  replaceTimelineFiles(core, snap.timelines);
  return true;
}

/**
 * TB3: the whole set of timeline files (null: not known yet). A director's asset that is the same
 * object as before keeps its binding (a director rebinds only when its asset changed).
 */
export function replaceTimelineFiles(
  core: TimelineCore,
  files: readonly TimelineFileEntry[] | null,
): void {
  core.files.clear();
  core.filesKnown = files !== null;
  if (files) for (const t of files) core.files.set(t.name, t);
  core.warned.clear(); // a still bad file / binding warns again after a change
}

function directorTimeline(data: JsonObject | null | undefined): string {
  const t = data?.['timeline'];
  return typeof t === 'string' ? t : '';
}

const directorKey = (d: { readonly entity: string; readonly component: string }): string =>
  `${d.entity}\u0000${d.component}`;

/**
 * TF1: the editor's scene is `name` now. Another scene than before forgets every Mute (they are
 * kept by entity and component id, and a copied scene file has the same ids).
 */
export function setTimelineCoreScene(core: TimelineCore, name: string): void {
  const replaced = core.sceneName !== null && core.sceneName !== name;
  core.sceneName = name;
  if (!replaced) return;
  core.mutedAway.clear();
  for (const d of core.directors) {
    d.muted = false;
    if (!d.audio.muted) continue;
    const audio = { ...d.audio };
    delete audio.muted;
    d.audio = audio;
  }
}

const runLabel = (d: TimelineDirectorRun): string => `${d.entity}/${d.component}`;

/**
 * Follows the enabled directors of `scene` (scene order). No allocation while the list is the
 * same; a change keeps the runs of the directors still there, drops the others (their layers
 * leave the stack) and sets the stack's layers.
 */
export function syncTimelineDirectors(core: TimelineCore, scene: Scene): void {
  const list = core.directors;
  let i = 0;
  let same = true;
  for (const e of scene.entities) {
    for (const c of e.components) {
      if (c.type !== TIMELINE_DIRECTOR_COMPONENT || !componentEnabled(c.data)) continue;
      const d = list[i];
      if (same && d && d.entity === e.id && d.component === c.id) d.data = c.data;
      else same = false;
      i++;
    }
  }
  if (same && i === list.length) return;
  const prev = new Map(list.map((d) => [directorKey(d), d]));
  const next: TimelineDirectorRun[] = [];
  const taken = new Set<string>();
  for (const ref of findTimelineDirectors(scene)) {
    const key = directorKey(ref);
    if (taken.has(key)) continue;
    taken.add(key);
    let run = prev.get(key);
    if (!run) {
      run = createDirectorRun(ref.entity, ref.component, ref.data);
      run.muted = core.mutedAway.delete(key);
    }
    run.data = ref.data;
    next.push(run);
  }
  for (const d of list) {
    if (taken.has(directorKey(d))) continue;
    if (d.muted) core.mutedAway.add(directorKey(d));
    clearTimelineLayer(d.layer);
    // RA1: its clock is gone; added again it starts afresh (a restart ends a liveOverride pause)
    if (core.params) unpauseTimelineParams(core.params, d);
  }
  core.directors = next;
  setTimelineStackLayers(
    core.stack,
    next.map((d) => d.layer),
  );
  core.conflictsDirty = true;
}

/** The main director's run (the first enabled one), or null. */
export const mainTimelineDirector = (core: TimelineCore): TimelineDirectorRun | null =>
  core.directors[0] ?? null;

/** The run of director `id` among the ones last synced (no scene read), or null. */
export function findTimelineDirectorRun(
  core: TimelineCore,
  id: TimelineDirectorId | undefined,
): TimelineDirectorRun | null {
  if (!id) return mainTimelineDirector(core);
  for (const d of core.directors)
    if (d.entity === id.entity && d.component === id.component) return d;
  return null;
}

/**
 * Director `id` of `scene` (the main director without `id`), after following the scene's
 * directors; null: no such enabled director (unknown) / no director at all.
 */
export function timelineCoreDirector(
  core: TimelineCore,
  scene: Scene,
  id?: TimelineDirectorId,
): TimelineDirectorRun | null {
  syncTimelineDirectors(core, scene);
  return findTimelineDirectorRun(core, id);
}

/**
 * The director's timeline file as known now: its bound asset, else the loaded file by name (a
 * director binds only with its first evaluated frame; RK2 L8: a seek before it needs the asset's
 * time model). Never warns.
 */
export function timelineCoreAssetOf(
  core: TimelineCore,
  d: TimelineDirectorRun,
): TimelineAsset | null {
  if (d.asset) return d.asset;
  const f = core.files.get(directorTimeline(d.data));
  return f?.status === 'ok' ? f.timeline : null;
}

/** The asset of `name`, or null (warned once: missing / bad / unreadable). */
function assetOf(core: TimelineCore, name: string): TimelineAsset | null {
  if (name === '') return null;
  const f = core.files.get(name);
  if (f?.status === 'ok') return f.timeline;
  if (!core.filesKnown) return null; // the files are not known yet
  if (!f)
    warnOnce(
      core,
      `[timeline] the director's timeline "${name}" has no file timelines/${name}.timeline.json; nothing is evaluated`,
    );
  else if (f.status === 'bad')
    warnOnce(
      core,
      `[timeline] timelines/${name}.timeline.json is unusable (${f.problems.slice(0, 3).join('; ')}); nothing is evaluated until it is fixed`,
    );
  else
    warnOnce(
      core,
      `[timeline] timelines/${name}.timeline.json could not be read (${f.problem}); nothing is evaluated`,
    );
  return null;
}

/** The layer shows nothing; the next evaluation fills it from a fresh output. */
function clearLayer(d: TimelineDirectorRun): void {
  clearTimelineLayer(d.layer);
  resetOutput(d);
}

/** The next evaluation writes every field again (after the runner or we cleared the layer). */
function resetOutput(d: TimelineDirectorRun): void {
  d.out = d.bound ? createTimelineOutput(d.bound) : null;
}

/** A fresh clock for the run's asset: Play = tick 0 (playOnAwake), Edit = the Edit playhead. */
function newClock(core: TimelineCore, d: TimelineDirectorRun): TimelineClock | null {
  const a = d.asset;
  if (!a) return null;
  const wrap: TimelineWrap = timelineDirectorWrap(d.data);
  if (core.playing) {
    const p = createTimelineClock(
      a.tickResolution,
      a.duration,
      wrap,
      timelineDirectorPlayOnAwake(d.data),
    );
    if (d.playSeek !== null) {
      seekTimelineClock(p, d.playSeek);
      d.startSeeked = true;
    }
    d.playSeek = null;
    return p;
  }
  const c = createTimelineClock(a.tickResolution, a.duration, wrap, false);
  seekTimelineClock(c, d.editTick);
  return c;
}

/** The clock now runs: Play, or Edit with Preview on. */
const running = (core: TimelineCore): boolean => core.playing || core.preview;

/** Play or Edit Preview: the runner evaluates the timeline stage every frame (with or without a director). */
export const timelineCoreRunning = (core: TimelineCore): boolean => running(core);

/** Some director's clock steps every frame now (Play, or Edit Preview) and its timeline is bound. */
export function timelineCoreEvaluating(core: TimelineCore): boolean {
  if (!running(core)) return false;
  for (const d of core.directors) if (d.bound !== null && d.clock !== null) return true;
  return false;
}

/**
 * TL13: the effective scene a `scene.get {layer: 'live'}` shows already carries the timeline's
 * values for the mirror revision `mirrorSeq`. A revision that arrived after the last evaluating
 * frame (a Play / Stop swap in flight, a `scene.apply`) is shown without them until the next frame
 * evaluates it; a read with `afterSeq` waits for that. True when nothing is evaluated.
 */
export function timelineCoreSettled(core: TimelineCore, mirrorSeq: number | null): boolean {
  // RF1: right after Play / Preview on the clock is not there yet, but the next frame applies it
  if (running(core) && core.starting) return false;
  if (!timelineCoreEvaluating(core) || mirrorSeq === null) return true;
  return core.seq !== null && core.seq >= mirrorSeq;
}

/**
 * Follows `scene` (the authored scene) for one director: its asset, the binding, its clock.
 * Called by `evaluateTimelineCore` every evaluated frame; cheap when nothing changed.
 */
function syncDirectorRun(core: TimelineCore, d: TimelineDirectorRun, scene: Scene): void {
  const name = directorTimeline(d.data);
  const asset = assetOf(core, name);
  const unbind = () => {
    // no usable timeline: no layer, no clock
    if (d.bound) {
      clearTimelineLayer(d.layer);
      core.conflictsDirty = true;
    }
    d.asset = null;
    d.bound = null;
    d.out = null;
    d.clock = null;
    dropClockState(d);
    d.bindScene = null;
    d.bindAsset = null;
    d.playSeek = null;
    d.timelineName = name;
  };
  if (!asset) return unbind();
  const renamed = name !== d.timelineName;
  d.asset = asset;
  d.timelineName = name;
  // CE-perf: an edit of some tracks (same scene, same field layout) rebinds only those tracks;
  // the layer keeps its slots and the output its values (the next evaluation writes what changed)
  const prevBound = d.bound;
  if (prevBound && d.out && d.bindScene === scene && d.bindAsset && d.bindAsset !== asset) {
    const bound = rebindTimelineTracks(prevBound, d.bindAsset, asset, scene, d.data);
    if (bound) {
      d.bound = bound;
      d.bindAsset = asset;
    }
  }
  // a new scene (it carries the director's `bindings`), asset or declaration of a material rebinds
  const materials = sceneRegistry.materials?.declarations() ?? 0;
  if (d.bindScene !== scene || d.bindAsset !== asset || d.bindMaterials !== materials) {
    let bound: ReturnType<typeof bindTimeline>;
    try {
      bound = bindTimeline(asset, scene, d.data as { bindings?: unknown });
    } catch (e) {
      // RB3 (authz L2): an asset the output cannot bind (an editor bug): no binding, one warning
      warnOnce(
        core,
        `[timeline] ${name}: cannot bind (${e instanceof Error ? e.message : String(e)})`,
      );
      return unbind();
    }
    d.bound = bound;
    d.bindScene = scene;
    d.bindAsset = asset;
    d.bindMaterials = materials;
    // unresolved bindings and overlaps come as bind warnings (one Console line each)
    for (const w of d.bound.warnings) warnOnce(core, `[timeline] ${name}: ${w}`);
    bindTimelineLayer(d.layer, d.bound);
    resetOutput(d);
    d.stopCleared = false;
    core.conflictsDirty = true;
  }
  if (renamed || !d.clock) {
    // a new director or a renamed timeline: its clock from the start (Edit: the playhead)
    if (renamed && !core.playing) d.editTick = 0;
    // RA1 (0028 §5): a clock that (re)starts ends a liveOverride pause like a seek / Restart
    if (core.params) unpauseTimelineParams(core.params, d);
    d.clock = running(core) ? newClock(core, d) : null;
    return;
  }
  const c = d.clock;
  c.tickResolution = asset.tickResolution;
  c.duration = asset.duration;
  c.wrap = timelineDirectorWrap(d.data);
  if (c.tick > c.duration) seekTimelineClock(c, c.duration);
}

type CurveShape = (PropertyCurve | ParamCurve) & { property?: string; component?: string };

/** A track's parts that decide its field slots, its binding and its bind warnings (not keys / clip timing). */
function sameTrackShape(a: TimelineTrack, b: TimelineTrack): boolean {
  if (a.id !== b.id || a.kind !== b.kind) return false;
  if (a.kind === 'event' || b.kind === 'event')
    return a.kind === 'event' && b.kind === 'event' && a.binding === b.binding;
  if (a.kind === 'param') {
    if (b.kind !== 'param' || a.param !== b.param) return false;
    if ((a.liveOverride ?? false) !== (b.liveOverride ?? false)) return false;
  } else if (b.kind === 'param' || a.binding !== b.binding) return false;
  if (a.clips.length !== b.clips.length) return false;
  if (a.kind === 'activation') return true;
  for (let i = 0; i < a.clips.length; i++) {
    const ca = (a.clips[i] as { curves: readonly CurveShape[] }).curves;
    const cb = (b.clips[i] as { curves: readonly CurveShape[] }).curves;
    if (ca.length !== cb.length) return false;
    for (let k = 0; k < ca.length; k++) {
      const x = ca[k]!;
      const y = cb[k]!;
      if (x.property !== y.property || x.component !== y.component || x.channel !== y.channel)
        return false;
      // number vs non-number curve (an empty curve is not a number curve, `bind.ts`)
      const nx = x.keys.length > 0 && typeof x.keys[0]!.value === 'number';
      const ny = y.keys.length > 0 && typeof y.keys[0]!.value === 'number';
      if (nx !== ny) return false;
    }
  }
  return true;
}

const slotKey = (f: TimelineFieldSlot): string =>
  f.target === 'param' ? timelineParamKey(f.field) : timelineFieldKey(f.entity, f.field);

/**
 * CE-perf (0033 D15, tech-debt 2026-12-13): `prev` (= `bindTimeline(prevAsset, scene, director)`)
 * for `asset`, an edit of `prevAsset` that keeps every track's shape (`sameTrackShape`: ids, order,
 * bindings, curve targets) and the asset's time model and easing names. Only the changed tracks (a
 * new object: the doc ops share every untouched subtree) and, EE4, the tracks that reference an
 * easing whose key data changed (`changedEasingNames`) are bound again, alone, and their curves
 * mapped onto `prev`'s field slots; the other bound tracks, the fields, activations, bindings and
 * warnings are `prev`'s. The result equals `bindTimeline(asset, scene, director)`. Null: the full
 * bind is needed (another shape, or a changed track that warns now).
 */
export function rebindTimelineTracks(
  prev: BoundTimeline,
  prevAsset: TimelineAsset,
  asset: TimelineAsset,
  scene: Scene,
  director: unknown,
): BoundTimeline | null {
  if (
    asset.tickResolution !== prevAsset.tickResolution ||
    asset.evaluation !== prevAsset.evaluation ||
    asset.displayRate.num !== prevAsset.displayRate.num ||
    asset.displayRate.den !== prevAsset.displayRate.den
  )
    return null;
  // a rename / delete / new easing can change any reference: the full bind
  const eased = changedEasingNames(prevAsset.easings, asset.easings);
  if (!eased) return null;
  const tracks = asset.tracks;
  const prevTracks = prevAsset.tracks;
  if (tracks.length !== prevTracks.length) return null;
  let changed: TimelineTrack[] | null = null;
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i]!;
    const p = prevTracks[i]!;
    if (t === p) {
      // same track, same shape: bound again with the new easing table when it uses a changed one
      if (trackUsesEasings(t, eased)) (changed ??= []).push(t);
      continue;
    }
    if (!sameTrackShape(t, p)) return null;
    (changed ??= []).push(t);
  }
  if (!changed) return prev;
  const part = bindTimeline(
    { ...asset, tracks: changed },
    scene,
    director as TimelineBindingSource,
  );
  if (part.warnings.length > 0) return null;
  const out = prev.tracks.slice();
  const at = new Map<string, number>();
  for (let i = 0; i < out.length; i++) at.set(out[i]!.id, i);
  if (at.size !== out.length) return null; // duplicated ids: no safe mapping
  let placed = 0;
  for (const nt of part.tracks) {
    const i = at.get(nt.id);
    if (i === undefined) return null;
    const pt = out[i]!;
    if (pt.kind !== nt.kind || pt.boundClips.length !== nt.boundClips.length) return null;
    const boundClips: BoundTrackClip[] = [];
    for (let c = 0; c < nt.boundClips.length; c++) {
      const clip = nt.boundClips[c]!;
      const pc = pt.boundClips[c]!;
      if (pc.curves.length !== clip.curves.length) return null;
      const curves: BoundTrackCurve[] = [];
      for (let k = 0; k < clip.curves.length; k++) {
        const cv = clip.curves[k]!;
        const slot = prev.fieldIndex.get(slotKey(part.fields[cv.slot]!));
        if (slot !== pc.curves[k]!.slot || cv.channel !== pc.curves[k]!.channel) return null;
        curves.push({ ...cv, slot });
      }
      boundClips.push({ ...clip, curves });
    }
    out[i] = { ...nt, activation: pt.activation, boundClips };
    placed++;
  }
  // a changed track bound in `prev` but not now (or the other way) changes the layout
  let had = 0;
  for (const t of changed) if (at.has(t.id)) had++;
  if (had !== placed) return null;
  // NOTE: `{ ...prev, tracks: out }` keeps every other BoundTimeline field from `prev`. A future
  // field derived from `asset.easings` must be rebuilt here, or it goes stale. The equivalence test
  // (`shape`) flattens functions to 'fn', so it would not catch that.
  return { ...prev, tracks: out };
}

/**
 * A field two directors write (a channel both animate, or an activation of the same entity): one
 * Console warning per field at bind (0028 §5: the later director in scene order wins). Allocates;
 * runs only after a binding / director change.
 */
function warnConflicts(core: TimelineCore): void {
  core.conflictsDirty = false;
  if (core.directors.length < 2) return;
  // field key -> channel -> the directors animating it (scene order)
  const by = new Map<string, { entity: string; field: string; channels: Map<number, string[]> }>();
  const add = (entity: string, field: string, channel: number, who: string) => {
    const key = `${entity}\u0000${field}`;
    let e = by.get(key);
    if (!e) by.set(key, (e = { entity, field, channels: new Map() }));
    let list = e.channels.get(channel);
    if (!list) e.channels.set(channel, (list = []));
    if (!list.includes(who)) list.push(who);
  };
  // CA3 (0037 §6.4): the same event track (timeline + track + entity) in several directors
  const events = new Map<string, { label: string; who: string[] }>();
  for (const d of core.directors) {
    const bound = d.bound;
    if (!bound) continue;
    const who = runLabel(d);
    for (const t of bound.tracks) {
      if (t.kind === 'activation') {
        const a = bound.activations[t.activation];
        if (a) add(a.entity, 'activation (every component enabled)', 0, who);
        continue;
      }
      for (const c of t.boundClips)
        for (const cv of c.curves) {
          const f = bound.fields[cv.slot];
          // TL18: a param two directors write (entity '': the message names the param)
          if (f) add(f.entity, f.field, cv.channel, who);
        }
    }
    for (const t of eventTracksOf(d, bound)) {
      const key = `${d.timelineName}\u0000${t.trackId}\u0000${t.entity}`;
      let e = events.get(key);
      if (!e)
        events.set(
          key,
          (e = { label: `event track ${t.trackId} of ${d.timelineName} on ${t.entity}`, who: [] }),
        );
      if (!e.who.includes(who)) e.who.push(who);
    }
  }
  for (const e of events.values()) {
    if (e.who.length < 2) continue;
    warnOnce(
      core,
      `[timeline] ${e.label} runs in more than one Timeline Director (${e.who.join(', ')}): its markers call the handlers once per director`,
    );
  }
  for (const e of by.values()) {
    let who: string[] | null = null;
    for (const list of e.channels.values())
      if (list.length > 1 && (!who || list.length > who.length)) who = list;
    if (!who) continue;
    warnOnce(
      core,
      `[timeline] ${e.entity === '' ? `param ${e.field}` : `${e.field} of ${e.entity}`} is driven by more than one Timeline Director (${who.join(', ')}): the later in scene order (${who.at(-1)!}) wins`,
    );
  }
}

/**
 * One frame (Play, or Edit Preview): follow the scene, advance every director's clock by `dt`,
 * evaluate and write each layer. Returns the main director's clock for `ctx.timeline` /
 * `onTimeline`, or null (no main director / timeline: the host clock).
 */
export function evaluateTimelineCore(
  core: TimelineCore,
  scene: Scene,
  dt: number,
  seq: number | null,
): ScriptTimeline | null {
  core.fired.length = 0;
  if (!running(core)) return null;
  syncTimelineDirectors(core, scene);
  core.starting = false;
  let main: ScriptTimeline | null = null;
  let any = false;
  const list = core.directors;
  const params = core.params;
  if (params) beginTimelineParams(params);
  for (let i = 0; i < list.length; i++) {
    const d = list[i]!;
    syncDirectorRun(core, d, scene);
    d.evalTick = null;
    const c = d.clock;
    const bound = d.bound;
    if (!c || !bound) continue;
    any = true;
    core.clockSource(d, dt);
    d.evalTick = c.tick;
    // 0037 §6.1 / §6.6: markers fire in Play only (never in Edit Preview)
    if (core.playing && c.pass !== 'none') collectFired(core, d, c, bound);
    if (!core.playing) d.editTick = c.tick;
    if (c.stopped) {
      if (!d.stopCleared) {
        clearLayer(d);
        d.stopCleared = true;
      }
    } else {
      d.stopCleared = false;
      if (!d.out) resetOutput(d);
      evalBoundTimeline(bound, c.tick, d.out!);
      applyTimelineOutput(d.layer, d.out!);
      if (params) gatherTimelineParams(params, bound, d.out!, d);
    }
    if (i === 0) main = scriptClockOf(d);
    else d.startSeeked = false; // onSeek is the main director's
  }
  // a param no evaluated director wrote this frame goes back to its base
  if (params) commitTimelineParams(params, core.warnOnce);
  if (core.conflictsDirty) warnConflicts(core);
  if (!any) return null;
  core.seq = seq;
  // RR4: the mirror batch (one series with the editor's scene / timeline batches) built from
  core.evalSnapshotSeq = seq ?? core.snapshotSeq;
  core.frames++;
  return main;
}

/** CA1: the markers the last Play frame passed, directors in scene order (reused; see the type). */
export const timelineCoreFired = (core: TimelineCore): readonly TimelineFiredEvent[] => core.fired;

/** The event tracks of `bound` whose binding resolved, in track order. */
function eventTracksOf(d: TimelineDirectorRun, bound: BoundTimeline): readonly BoundEventTrack[] {
  if (d.eventsOf === bound) return d.events;
  const entities = new Map<string, string>();
  for (const b of bound.bindings) if (b.entity !== null) entities.set(b.trackId, b.entity);
  const list: BoundEventTrack[] = [];
  for (const t of d.asset?.tracks ?? []) {
    if (t.kind !== 'event' || t.markers.length === 0) continue;
    const entity = entities.get(t.id);
    if (entity !== undefined) list.push({ trackId: t.id, entity, markers: t.markers });
  }
  d.events = list;
  d.eventsOf = bound;
  return list;
}

const passRanges = [0, 0, 0, 0];

/**
 * Append director `d`'s markers in its clock's last pass to `core.fired`, merged in pass order
 * (stable: track order, then list order). Binary search per track, no allocation once the pool
 * is warm.
 */
function collectFired(
  core: TimelineCore,
  d: TimelineDirectorRun,
  c: TimelineClock,
  bound: BoundTimeline,
): void {
  const tracks = eventTracksOf(d, bound);
  const fired = core.fired;
  const pool = core.firedPool;
  const from = fired.length;
  for (let ti = 0; ti < tracks.length; ti++) {
    const t = tracks[ti]!;
    const k = markerPassRange(c, t.markers, passRanges);
    for (let r = 0; r < k; r++) {
      const to = passRanges[r * 2 + 1]!;
      for (let j = passRanges[r * 2]!; j < to; j++) {
        const m = t.markers[j]!;
        const n = fired.length;
        let e = pool[n];
        if (!e) {
          e = {
            director: d,
            tick: 0,
            time: 0,
            entity: '',
            event: '',
            arg: undefined,
            trackId: '',
            markerId: '',
          };
          pool.push(e);
        }
        e.director = d;
        e.tick = m.tick;
        e.time = m.tick / c.tickResolution;
        e.entity = t.entity;
        e.event = m.event;
        e.arg = m.arg;
        e.trackId = t.trackId;
        e.markerId = m.id;
        fired.push(e);
      }
    }
  }
  // merge the tracks: stable insertion sort of this director's part in pass order
  for (let i = from + 1; i < fired.length; i++) {
    const e = fired[i]!;
    const key = passOrderKey(c, e.tick);
    let j = i - 1;
    while (j >= from && passOrderKey(c, fired[j]!.tick) > key) {
      fired[j + 1] = fired[j]!;
      j--;
    }
    fired[j + 1] = e;
  }
}

/**
 * TBR2 (0031 D16, shared contract): the `{director: tick}` stamp of what the layers show now: each
 * director evaluated by the last evaluating frame at its tick. RR3 (state L2): plus the timeline
 * snapshot version those layers were built from (`STAMP_SEQ_KEY`) and, with `selected` (the
 * primary selected entity), the key naming it, so the editor can tell values from before its own
 * commit / selection change. `prev` itself when it says the same (no allocation, no key string
 * built, on a paused / held frame); null when the timeline does not evaluate (Edit without
 * Preview) or no director has a clock.
 */
export function timelineCoreStamp(
  core: TimelineCore,
  prev: EffectiveStamp | null,
  selected: string | null = null,
): EffectiveStamp | null {
  if (!running(core)) return null;
  if (selected !== core.stampSelected) {
    core.stampSelected = selected;
    core.stampSelectedKey = selected === null ? null : selectionStampKey(selected);
  }
  const selKey = core.stampSelectedKey;
  const seq = core.evalSnapshotSeq;
  let n = 0;
  let same = prev !== null && prev[STAMP_SEQ_KEY] === seq && (selKey === null || selKey in prev);
  for (const d of core.directors) {
    if (d.evalTick === null) continue;
    n++;
    if (same && prev![d.stampKey] !== d.evalTick) same = false;
  }
  if (n === 0) return null;
  n += selKey === null ? 1 : 2;
  if (same) {
    const count = prev === core.stampOut ? core.stampCount : Object.keys(prev!).length;
    if (count === n) return prev;
  }
  const out: { [k: string]: number } = { [STAMP_SEQ_KEY]: seq };
  if (selKey !== null) out[selKey] = 1;
  for (const d of core.directors) if (d.evalTick !== null) out[d.stampKey] = d.evalTick;
  core.stampOut = out;
  core.stampCount = n;
  return out;
}

/** RF4: whether the main clock that just evaluated started at a seek (once; the runner calls onSeek). */
export function takeTimelineCoreStartSeeked(core: TimelineCore): boolean {
  const d = mainTimelineDirector(core);
  if (!d) return false;
  const s = d.startSeeked;
  d.startSeeked = false;
  return s;
}

/** A director's clock as `ctx.timeline` (its reused object; null without a clock). */
export function scriptClockOf(d: TimelineDirectorRun | null): ScriptTimeline | null {
  const c = d?.clock;
  if (!d || !c || !d.bound) return null;
  const s = d.scriptClock;
  s.tick = c.tick;
  s.time = c.tick / c.tickResolution;
  s.frame = c.tick / d.bound.ticksPerFrame;
  s.dt = c.dt;
  s.playing = c.playing;
  return s;
}

/**
 * Play (`playing` true) / Stop (false) of the editor. Play: every clock starts afresh on the
 * first frame; Stop: the clocks go (the runner clears the layers; Edit Preview then starts from
 * each Edit playhead). No-op when unchanged.
 */
export function setTimelineCorePlaying(core: TimelineCore, playing: boolean): void {
  if (playing === core.playing) return;
  core.playing = playing;
  if (core.params) releaseTimelineParams(core.params);
  for (const d of core.directors) {
    d.clock = null;
    dropClockState(d);
    d.playSeek = null;
    d.startSeeked = false;
    d.evalTick = null;
    resetOutput(d);
  }
  core.starting = running(core);
}

/**
 * Restart (scene.restart; Play / Stop with restart): every clock back to tick 0. The runner
 * cleared the layers. Called after the core followed Play / Stop (RA1): a clock dropped by that
 * switch is not there, so the Edit playhead survives Play / Stop with restart (0028 §9); a
 * Restart in Edit Preview (a clock there) sets it to 0.
 */
export function restartTimelineCore(core: TimelineCore): void {
  for (const d of core.directors) {
    resetOutput(d);
    if (core.params) unpauseTimelineParams(core.params, d);
    d.stopCleared = false;
    d.playSeek = null;
    const c = d.clock;
    if (!c) continue;
    if (!core.playing) d.editTick = 0;
    if (core.playing && timelineDirectorPlayOnAwake(d.data)) restartTimelineClock(c);
    else {
      seekTimelineClock(c, 0);
      setTimelineClockPlaying(c, false);
    }
  }
}

/** Edit Preview on / off (every director). Off drops the clocks (the runner restores the authored values). */
export function setTimelineCorePreview(core: TimelineCore, on: boolean): void {
  if (on === core.preview) return;
  core.preview = on;
  if (!core.playing) {
    if (core.params) releaseTimelineParams(core.params);
    for (const d of core.directors) {
      d.clock = null;
      dropClockState(d);
      d.evalTick = null;
      resetOutput(d);
    }
    core.starting = on;
  }
}

/** Transport play / pause of director `d`'s clock (Play, or Edit Preview); false: no clock now. */
export function setTimelineCoreTransport(
  d: TimelineDirectorRun | null,
  playing: boolean,
  params: TimelineParamPort | null = null,
): boolean {
  const c = d?.clock;
  if (!d || !c) return false;
  // TF1: also at the end after a paused seek (which clears `ended`)
  const atEnd = c.ended || (!c.playing && c.wrap !== 'loop' && c.tick >= c.duration);
  if (playing && atEnd) {
    // play at the end starts over (a restart: it ends a liveOverride pause, TL22)
    if (params) unpauseTimelineParams(params, d);
    seekTimelineClock(c, 0);
  }
  setTimelineClockPlaying(c, playing);
  if (playing) d.stopCleared = false;
  return true;
}

/**
 * The director's timeline length (ticks): the bound asset's, else (Edit without Preview, no
 * sync yet) the one its `timeline` names in the files; Infinity when unknown.
 */
function durationOf(core: TimelineCore, d: TimelineDirectorRun): number {
  if (d.asset) return d.asset.duration;
  const f = core.files.get(directorTimeline(d.data));
  return f?.status === 'ok' ? f.timeline.duration : Infinity;
}

/**
 * Seek director `d` to `tick`: its clock jumps (clamped to [0, duration]; the next frame
 * evaluates it with dt 0). Returns the clock (the main director's goes to the runner's `onSeek`;
 * null: no clock now; in Edit the playhead still moves, in Play the clock starts there).
 */
export function seekTimelineCore(
  core: TimelineCore,
  d: TimelineDirectorRun | null,
  tick: number,
): ScriptTimeline | null {
  if (!d) return null;
  if (core.params) unpauseTimelineParams(core.params, d);
  const c = d.clock;
  const t = Math.min(Math.max(0, Number.isFinite(tick) ? tick : 0), durationOf(core, d));
  if (!core.playing) d.editTick = t;
  if (!c) {
    if (core.playing) d.playSeek = t;
    return null;
  }
  seekTimelineClock(c, tick);
  c.dt = 0; // a seek frame advances nothing
  if (!core.playing) d.editTick = c.tick;
  d.stopCleared = false;
  return scriptClockOf(d);
}

/** `timeline.state` of director `d` (null: no such director; `director` is null then). */
export function timelineCoreState(
  core: TimelineCore,
  d: TimelineDirectorRun | null = mainTimelineDirector(core),
): TimelineState {
  const s = scriptClockOf(d);
  const tick = s ? s.tick : core.playing || !d ? 0 : d.editTick;
  const res = d?.asset?.tickResolution ?? 0;
  const tpf = d?.bound?.ticksPerFrame ?? 0;
  return {
    director: d
      ? { entity: d.entity, component: d.component, timeline: directorTimeline(d.data) }
      : null,
    tick,
    frame: s ? s.frame : tpf > 0 ? tick / tpf : 0,
    seconds: s ? s.time : res > 0 ? tick / res : 0,
    playing: s ? s.playing : false,
    previewing: core.preview,
    seq: core.seq,
    // CA4 (0037 §3.14)
    clock: d ? d.clockKind : 'accumulated',
    audio: d ? d.audio : NO_TIMELINE_AUDIO,
    evalAt: d ? d.evalAt : 0,
  };
}
