/**
 * TL08 (decision 0028 §6 / §8 / §9): the timeline runtime's decisions, plain data + functions with
 * no window / endpoint / host in reach (the wiring is ./timeline.ts). It picks the main director
 * (the first enabled `timelineDirector` in scene order; the others are warned once and ignored in
 * A1), binds its timeline to the authored scene, keeps the director's clock across Play / Stop /
 * Restart / seek / Edit Preview and writes each frame's values into the runner's timeline layer.
 *
 * - Play: the clock starts at tick 0 (`playOnAwake` false: paused at 0); Restart goes back to 0;
 *   Stop drops the clock (the runner clears the layer). `wrap: stop` at the end clears the layer.
 * - Edit Preview: a paused clock at the Edit playhead (kept across Play and toggles); the
 *   transport may play / pause / seek it. Off drops the clock (the runner restores authored).
 * - A seek between frames returns the clock for the runner's `onSeek` (once); the frame that
 *   evaluates it reports no seek, and a loop wrap is not a seek.
 * - A new timeline snapshot, a scene change or a director change rebinds; a director's renamed
 *   `timeline` restarts its clock at 0. Missing / bad files and bind problems warn once each
 *   (until the next snapshot) and never throw.
 */
import {
  bindTimeline,
  createTimelineClock,
  createTimelineOutput,
  evalBoundTimeline,
  restartTimelineClock,
  seekTimelineClock,
  setTimelineClockPlaying,
  stepTimelineClock,
  type BoundTimeline,
  type TimelineAsset,
  type TimelineClock,
  type TimelineOutput,
  type TimelineWrap,
} from '@render-riff/timeline';
import {
  applyTimelineOutput,
  bindTimelineLayer,
  clearTimelineLayer,
  componentEnabled,
  TIMELINE_DIRECTOR_COMPONENT,
  timelineDirectorPlayOnAwake,
  timelineDirectorWrap,
  type JsonObject,
  type Scene,
  type ScriptTimeline,
  type TimelineLayer,
} from '@render-riff/scene';
import type { TimelineFileEntry, TimelineSnapshot } from '../../../../shared/timeline-files';
import type { TimelineState } from '../protocol';

export type { TimelineState };

/** A `timelineDirector` component of the scene. */
export type TimelineDirectorRef = {
  readonly entity: string;
  readonly component: string;
  readonly data: JsonObject;
};

export type TimelineCore = {
  readonly layer: TimelineLayer;
  readonly warn: (message: string) => void;
  /** Warnings given since the last snapshot (each once). */
  readonly warned: Set<string>;
  snapshotSeq: number;
  readonly files: Map<string, TimelineFileEntry>;
  /** Play (the editor's state) vs Edit. */
  playing: boolean;
  preview: boolean;
  director: TimelineDirectorRef | null;
  /** The director's `timeline` the clock belongs to. */
  timelineName: string;
  asset: TimelineAsset | null;
  bound: BoundTimeline | null;
  /** The inputs of `bound` (rebind when one changes). */
  bindScene: Scene | null;
  bindAsset: TimelineAsset | null;
  bindDirector: string;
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
  /** RF1: Play / Preview on since the last evaluating frame (the layer is not applied yet). */
  starting: boolean;
  /** Seq of the last frame that evaluated. */
  seq: number | null;
  /** Frames evaluated (a seek's answer waits for the next one). */
  frames: number;
  /** Reused `ctx.timeline` value (no allocation per frame). */
  readonly scriptClock: { -readonly [K in keyof ScriptTimeline]: ScriptTimeline[K] };
};

export function createTimelineCore(
  layer: TimelineLayer,
  warn: (message: string) => void,
): TimelineCore {
  return {
    layer,
    warn,
    warned: new Set(),
    snapshotSeq: 0,
    files: new Map(),
    playing: false,
    preview: false,
    director: null,
    timelineName: '',
    asset: null,
    bound: null,
    bindScene: null,
    bindAsset: null,
    bindDirector: '',
    out: null,
    clock: null,
    stopCleared: false,
    editTick: 0,
    playSeek: null,
    startSeeked: false,
    starting: false,
    seq: null,
    frames: 0,
    scriptClock: { time: 0, frame: 0, tick: 0, dt: 0, playing: false },
  };
}

const warnOnce = (core: TimelineCore, message: string): void => {
  if (core.warned.has(message)) return;
  core.warned.add(message);
  core.warn(message);
};

/**
 * The directors of `scene` in scene order: `main` = the first enabled one; `ignored` = the other
 * enabled ones (A1 evaluates one director; 0028 §8).
 */
export function findTimelineDirectors(scene: Scene): {
  main: TimelineDirectorRef | null;
  ignored: TimelineDirectorRef[];
} {
  let main: TimelineDirectorRef | null = null;
  const ignored: TimelineDirectorRef[] = [];
  for (const e of scene.entities) {
    for (const c of e.components) {
      if (c.type !== TIMELINE_DIRECTOR_COMPONENT || !componentEnabled(c.data)) continue;
      const ref = { entity: e.id, component: c.id, data: c.data };
      if (main) ignored.push(ref);
      else main = ref;
    }
  }
  return { main, ignored };
}

/** A new snapshot of the project's timeline files (an older `seq` is dropped: false). */
export function setTimelineSnapshot(core: TimelineCore, snap: TimelineSnapshot): boolean {
  if (snap.seq <= core.snapshotSeq) return false;
  core.snapshotSeq = snap.seq;
  core.files.clear();
  for (const t of snap.timelines) core.files.set(t.name, t);
  core.warned.clear(); // a still bad file / binding warns again after a change on disk
  return true;
}

const directorTimeline = (d: TimelineDirectorRef | null): string => {
  const t = d?.data['timeline'];
  return typeof t === 'string' ? t : '';
};

/** The asset of `name`, or null (warned once: missing / bad / unreadable). */
function assetOf(core: TimelineCore, name: string): TimelineAsset | null {
  if (name === '') return null;
  const f = core.files.get(name);
  if (f?.status === 'ok') return f.timeline;
  if (core.snapshotSeq === 0) return null; // the files are not known yet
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
function clearLayer(core: TimelineCore): void {
  clearTimelineLayer(core.layer);
  resetOutput(core);
}

/** The next evaluation writes every field again (after the runner or we cleared the layer). */
function resetOutput(core: TimelineCore): void {
  core.out = core.bound ? createTimelineOutput(core.bound) : null;
}

/** A fresh clock for the current asset: Play = tick 0 (playOnAwake), Edit = the Edit playhead. */
function newClock(core: TimelineCore): TimelineClock | null {
  const a = core.asset;
  const d = core.director;
  if (!a || !d) return null;
  const wrap: TimelineWrap = timelineDirectorWrap(d.data);
  if (core.playing) {
    const p = createTimelineClock(
      a.tickResolution,
      a.duration,
      wrap,
      timelineDirectorPlayOnAwake(d.data),
    );
    if (core.playSeek !== null) {
      seekTimelineClock(p, core.playSeek);
      core.startSeeked = true;
    }
    core.playSeek = null;
    return p;
  }
  const c = createTimelineClock(a.tickResolution, a.duration, wrap, false);
  seekTimelineClock(c, core.editTick);
  return c;
}

/** The clock now runs: Play, or Edit with Preview on. */
const running = (core: TimelineCore): boolean => core.playing || core.preview;

/** Play or Edit Preview: the runner evaluates the timeline stage every frame (with or without a director). */
export const timelineCoreRunning = (core: TimelineCore): boolean => running(core);

/** The director's clock steps every frame now (Play, or Edit Preview) and a timeline is bound. */
export const timelineCoreEvaluating = (core: TimelineCore): boolean =>
  running(core) && core.bound !== null && core.clock !== null;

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
 * Follows `scene` (the authored scene): the main director, its asset, the binding. Called by
 * `evaluateTimelineCore` every evaluated frame; cheap when nothing changed.
 */
export function syncTimelineCore(core: TimelineCore, scene: Scene): void {
  const { main, ignored } = findTimelineDirectors(scene);
  for (const d of ignored)
    warnOnce(
      core,
      `[timeline] more than one Timeline Director: ${d.entity}/${d.component} is ignored (the first enabled one, ${main!.entity}/${main!.component}, drives the timeline)`,
    );
  const prev = core.director;
  const sameDirector =
    !!prev && !!main && prev.entity === main.entity && prev.component === main.component;
  const name = directorTimeline(main);
  core.director = main;
  const asset = main ? assetOf(core, name) : null;
  if (!main || !asset) {
    // director gone / disabled / no usable timeline: no layer, no clock
    if (core.bound) clearTimelineLayer(core.layer);
    core.asset = null;
    core.bound = null;
    core.out = null;
    core.clock = null;
    core.bindScene = null;
    core.bindAsset = null;
    core.playSeek = null;
    core.timelineName = name;
    return;
  }
  const directorKey = JSON.stringify([main.entity, main.component, main.data['bindings'] ?? null]);
  const renamed = !!prev && (!sameDirector || name !== core.timelineName);
  core.asset = asset;
  core.timelineName = name;
  if (core.bindScene !== scene || core.bindAsset !== asset || core.bindDirector !== directorKey) {
    core.bound = bindTimeline(asset, scene, main.data as { bindings?: unknown });
    core.bindScene = scene;
    core.bindAsset = asset;
    core.bindDirector = directorKey;
    // unresolved bindings and overlaps come as bind warnings (one Console line each)
    for (const w of core.bound.warnings) warnOnce(core, `[timeline] ${name}: ${w}`);
    bindTimelineLayer(core.layer, core.bound);
    resetOutput(core);
    core.stopCleared = false;
  }
  if (renamed || !core.clock) {
    // a new director or a renamed timeline: its clock from the start (Edit: the playhead)
    if (renamed && !core.playing) core.editTick = 0;
    core.clock = running(core) ? newClock(core) : null;
    return;
  }
  const c = core.clock;
  c.tickResolution = asset.tickResolution;
  c.duration = asset.duration;
  c.wrap = timelineDirectorWrap(main.data);
  if (c.tick > c.duration) seekTimelineClock(c, c.duration);
}

/**
 * One frame (Play, or Edit Preview): follow the scene, advance the clock by `dt`, evaluate and
 * write the layer. Returns the main director's clock for `ctx.timeline` / `onTimeline`, or null
 * (no director / timeline: the host clock).
 */
export function evaluateTimelineCore(
  core: TimelineCore,
  scene: Scene,
  dt: number,
  seq: number | null,
): ScriptTimeline | null {
  if (!running(core)) return null;
  syncTimelineCore(core, scene);
  core.starting = false;
  const c = core.clock;
  const bound = core.bound;
  if (!c || !bound) return null;
  stepTimelineClock(c, dt);
  if (!core.playing) core.editTick = c.tick;
  if (c.stopped) {
    if (!core.stopCleared) {
      clearLayer(core);
      core.stopCleared = true;
    }
  } else {
    core.stopCleared = false;
    if (!core.out) resetOutput(core);
    evalBoundTimeline(bound, c.tick, core.out!);
    applyTimelineOutput(core.layer, core.out!);
  }
  core.seq = seq;
  core.frames++;
  return scriptClockOf(core);
}

/** RF4: whether the clock that just evaluated started at a seek (once; the runner calls onSeek). */
export function takeTimelineCoreStartSeeked(core: TimelineCore): boolean {
  const s = core.startSeeked;
  core.startSeeked = false;
  return s;
}

/** The clock as `ctx.timeline` (the reused object; null without a clock). */
export function scriptClockOf(core: TimelineCore): ScriptTimeline | null {
  const c = core.clock;
  if (!c || !core.bound) return null;
  const s = core.scriptClock;
  s.tick = c.tick;
  s.time = c.tick / c.tickResolution;
  s.frame = c.tick / core.bound.ticksPerFrame;
  s.dt = c.dt;
  s.playing = c.playing;
  return s;
}

/**
 * Play (`playing` true) / Stop (false) of the editor. Play: the clock starts afresh on the first
 * frame; Stop: the clock goes (the runner clears the layer; Edit Preview then starts from the Edit
 * playhead). No-op when unchanged.
 */
export function setTimelineCorePlaying(core: TimelineCore, playing: boolean): void {
  if (playing === core.playing) return;
  core.playing = playing;
  core.clock = null;
  core.playSeek = null;
  core.startSeeked = false;
  core.starting = running(core);
  resetOutput(core);
}

/** Restart (scene.restart; Play with restart): the clock back to tick 0. The runner cleared the layer. */
export function restartTimelineCore(core: TimelineCore): void {
  resetOutput(core);
  core.stopCleared = false;
  core.playSeek = null;
  const c = core.clock;
  if (!core.playing) core.editTick = 0;
  if (!c || !core.director) return;
  if (core.playing && timelineDirectorPlayOnAwake(core.director.data)) restartTimelineClock(c);
  else {
    seekTimelineClock(c, 0);
    setTimelineClockPlaying(c, false);
  }
}

/** Edit Preview on / off. Off drops the clock (the runner restores the authored values). */
export function setTimelineCorePreview(core: TimelineCore, on: boolean): void {
  if (on === core.preview) return;
  core.preview = on;
  if (!core.playing) {
    core.clock = null;
    core.starting = on;
    resetOutput(core);
  }
}

/** Transport play / pause of the main director's clock (Play, or Edit Preview). */
export function setTimelineCoreTransport(core: TimelineCore, playing: boolean): boolean {
  const c = core.clock;
  if (!c) return false;
  if (playing && c.ended) seekTimelineClock(c, 0); // play at the end starts over
  setTimelineClockPlaying(c, playing);
  if (playing) core.stopCleared = false;
  return true;
}

/**
 * The main director's timeline length (ticks): the bound asset's, else (Edit without Preview, no
 * sync yet) the one `scene`'s main director names in the files; Infinity when unknown.
 */
function durationOf(core: TimelineCore, scene: Scene | undefined): number {
  if (core.asset) return core.asset.duration;
  if (!scene) return Infinity;
  const f = core.files.get(directorTimeline(findTimelineDirectors(scene).main));
  return f?.status === 'ok' ? f.timeline.duration : Infinity;
}

/**
 * Seek to `tick`: the clock jumps (clamped to [0, duration]; the next frame evaluates it with dt
 * 0). Returns the clock for the runner's `onSeek` (null: no clock now; in Edit the playhead still
 * moves, in Play the clock starts there). `scene` (the authored scene) names the director whose
 * duration clamps a seek without a clock.
 */
export function seekTimelineCore(
  core: TimelineCore,
  tick: number,
  scene?: Scene,
): ScriptTimeline | null {
  const c = core.clock;
  const t = Math.min(Math.max(0, Number.isFinite(tick) ? tick : 0), durationOf(core, scene));
  if (!core.playing) core.editTick = t;
  if (!c) {
    if (core.playing) core.playSeek = t;
    return null;
  }
  seekTimelineClock(c, tick);
  c.dt = 0; // a seek frame advances nothing
  if (!core.playing) core.editTick = c.tick;
  core.stopCleared = false;
  return scriptClockOf(core);
}

/** `timeline.state`. */
export function timelineCoreState(core: TimelineCore): TimelineState {
  const d = core.director;
  const c = core.clock;
  const s = c ? scriptClockOf(core) : null;
  const tick = s ? s.tick : core.playing ? 0 : core.editTick;
  const res = core.asset?.tickResolution ?? 0;
  const tpf = core.bound?.ticksPerFrame ?? 0;
  return {
    director: d
      ? { entity: d.entity, component: d.component, timeline: directorTimeline(d) }
      : null,
    tick,
    frame: s ? s.frame : tpf > 0 ? tick / tpf : 0,
    seconds: s ? s.time : res > 0 ? tick / res : 0,
    playing: s ? s.playing : false,
    previewing: core.preview,
    seq: core.seq,
  };
}
