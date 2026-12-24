/**
 * TL08 (decision 0028 §6 / §8 / §9): the engine service's timeline runtime. The decisions live in
 * ./timeline-core.ts (plain functions, vitest); this wires them:
 *
 * - the script runner's timeline evaluation (every runner frame of Play, and of Edit while
 *   Preview is on): every director's clock steps, its values go into its own layer of the
 *   runner's timeline stack (TL17); the main director's seconds / dt go into the shaders
 *   (`setTimelineRenderHost`; null without a director);
 * - Play / Stop followed from `ctx.playing` before each frame and before a transport / seek /
 *   wait acts (RF1); Restart through `restart()`;
 * - the project's timeline files: TB3 (decision 0029 §3) the editor's documents mirrored into
 *   `core.files` (./timeline-mirror.ts; wired with the scene mirror in host/engine-service.ts, one
 *   seq series); an edited asset rebinds its director;
 * - TB4: the `timeline.state` push event (./timeline-push.ts): on every change and every 250 ms
 *   while a clock runs; sent again on every new editor link;
 * - the transport: `timeline.preview` / `timeline.transport` commands, `timeline.state` /
 *   `timeline.seek` requests (seek answers after the frame that evaluated it). Each names a
 *   director (TL17; default: the main director); Preview applies to every director.
 *
 * - CA4 (decision 0037 §3): with `deps.audio` every director's clock steps through the audio
 *   clock (./timeline-audio.ts: a timeline with `audio` runs on the output's AudioContext); its
 *   sources follow the clocks once per frame and after every transport message. A scrub step
 *   (`timeline.seek {scrub: true}`) holds the director paused; the release resumes it.
 *
 * Panic Safe needs nothing here: the runner holds the project's definitions (no project
 * `onTimeline`), the evaluation keeps running.
 */
import type { ScriptTimeline } from '@render-riff/scene';
import type { TimelineDirectorId, TimelineSeekTarget, TimelineState } from '../protocol';
import { addClientRenderHost, setTimelineRenderHost, type RenderHost } from '../render-host';
import { SCRIPT_CLIENT_ORDER, type ScriptOutput } from '../script-output';
import type { EngineContext } from './context';
import { hasParam, resolveParam } from '@render-riff/params';
import { setTimelineClockPlaying, ticksPerFrame, type TimelineClock } from '@render-riff/timeline';
import { createTimelinePusher, wallClockNow } from './timeline-push';
import {
  disposeTimelineAudio,
  reconcileTimelineAudio,
  setTimelineAudioMuted,
  type TimelineAudio,
} from './timeline-audio';
import { listDeclaredParams } from './params-declared';
import { handleLiveEntities } from './live-entities';
import { releaseTimelineParams, type TimelineParamTarget } from './timeline-params';
import {
  createTimelineCore,
  timelineCoreAssetOf,
  evaluateTimelineCore,
  findTimelineDirectorRun,
  syncTimelineDirectors,
  restartTimelineCore,
  seekTimelineCore,
  takeTimelineCoreStartSeeked,
  setTimelineCorePlaying,
  setTimelineCorePreview,
  setTimelineCoreTransport,
  timelineCoreRunning,
  timelineCoreDirector,
  timelineCoreSettled,
  timelineCoreStamp,
  timelineCoreState,
  type TimelineCore,
  type TimelineDirectorRun,
} from './timeline-core';

/** A seek's answer waits at most this long for a frame that evaluates it (no frames: hidden). */
export const TIMELINE_SEEK_WAIT_MS = 1000;

export type TimelineDeps = {
  host: RenderHost;
  scripts: ScriptOutput;
  /** TB4: the wall clock (ms) of the `timeline.state` event's `at` and of `evalAt` (tests). */
  now?: () => number;
  /**
   * CA4 (0037 §3): the audio clock (./timeline-audio.ts); absent: every clock is accumulated
   * (no `AudioContext`, tests).
   */
  audio?: TimelineAudio | null;
};

export type TimelineFeature = {
  readonly core: TimelineCore;
  /**
   * `timeline.state` now: of `director` (TL17; default the main director). RA1: follows the
   * scene's directors first (also in Edit before any Play / Preview), so the answer and the
   * transport / seek that follow it see the same directors. An unknown director answers
   * `director: null`.
   */
  state(director?: TimelineDirectorId): TimelineState;
  /** RA1: follow the editor's Play / Stop now (play.set calls it; Stop releases the param holds at once). */
  followPlaying(): void;
  /** Edit Preview on / off (0028 §9; every director). */
  setPreview(on: boolean): void;
  /** Transport play / pause of a director's clock (default the main one); false: no clock now. */
  setTransport(playing: boolean, director?: TimelineDirectorId): boolean;
  /** Seek a director (`to.director`, default the main one); resolves after the frame that evaluated it (its seq). */
  seek(to: TimelineSeekTarget): Promise<TimelineState>;
  /**
   * TL13: resolves after the next frame that evaluated the timeline (at once in Edit without
   * Preview; at most `TIMELINE_SEEK_WAIT_MS`): a transport / Preview change has shown by
   * then, and `timeline.state` carries that frame's seq. Every director evaluates in that frame.
   */
  whenEvaluated(): Promise<void>;
  /** TL13: the live scene of mirror revision `mirrorSeq` already carries the timeline values. */
  settled(mirrorSeq: number | null): boolean;
  /** C403 / Play or Stop with restart: the clocks back to 0 (after the runner's restart; follows Play / Stop first). */
  restart(): void;
  dispose(): void;
};

/** The tick `to` names (`tick`, else `frame`, else `seconds`) on director `d`; null when it names none / no timeline. */
export function seekTick(
  d: Pick<TimelineDirectorRun, 'asset' | 'bound'> | null,
  to: TimelineSeekTarget,
): number | null {
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (num(to.tick)) return to.tick;
  // RK2 L8: the bound timeline appears with the first evaluation; a seek before it (Preview just
  // turned on) reads the same ticks per frame from the asset instead of being dropped
  const a = d?.asset;
  const tpf =
    d?.bound?.ticksPerFrame ?? (a ? ticksPerFrame(a.tickResolution, a.displayRate) : undefined);
  if (num(to.frame) && tpf) return to.frame * tpf;
  const res = d?.asset?.tickResolution;
  if (num(to.seconds) && res) return to.seconds * res;
  return null;
}

export function createTimeline(ctx: EngineContext, deps: TimelineDeps): TimelineFeature {
  const { endpoint } = ctx;
  const { host, scripts } = deps;
  // TL18: param tracks write the host post params, `panic.*` and (while open) the stage-3 view's
  // registry; the view opening / closing re-resolves. (`panic.*` tracks never get here: RA2 drops
  // them when the timeline is bound, packages/timeline/src/bind.ts)
  const params = ctx.timelineParams;
  params.resolve = (id): TimelineParamTarget | null => {
    const post = resolveParam(host.post.registry, id);
    if (post) return post;
    const view = ctx.runtime?.resolveParam?.(id);
    if (view) return view;
    const panic = id.startsWith('panic.') ? id.slice('panic.'.length) : null;
    return panic !== null && hasParam(host.panic.set, panic)
      ? { set: host.panic.set, param: panic }
      : null;
  };
  // FU3: also when the view's lanes changed (a lane that comes back has a new set)
  // G5P3, M3a: and when the params of a post pass or a material came or went
  let key = { view: undefined as unknown, files: -1 };
  params.resolveKey = () => {
    const view = ctx.runtime?.paramsKey?.() ?? ctx.runtime;
    const files = host.post.files.revision;
    if (key.view !== view || key.files !== files) key = { view, files };
    return key;
  };
  params.canonical = (id) => ctx.runtime?.canonicalParamId?.(id) ?? id;
  const audio = deps.audio ?? null;
  const core = createTimelineCore(
    scripts.timelineStack(),
    (message) => {
      console.warn(message);
      endpoint.emit({ type: 'script.warn', message });
    },
    params,
    audio?.clockSource,
  );
  const now = deps.now ?? wallClockNow;
  /** CA4 (0037 §3.6): the audio follows the clocks (every frame and after every transport message). */
  const reconcileAudio = () => {
    if (audio) reconcileTimelineAudio(audio, core);
  };
  /**
   * CA4 (0037 §3.8, M2): directors held under a panel scrub: the clock and whether it played
   * before (a release resumes that, armed at the last tick).
   */
  const scrubs = new Map<TimelineDirectorRun, { clock: TimelineClock; playing: boolean }>();
  // TBR2 (0031 D16): the `{director: tick}` stamp of the effective values
  scripts.setStampSource((prev, primary) => timelineCoreStamp(core, prev, primary));
  const pusher = createTimelinePusher({ core, emit: (e) => endpoint.emit(e), now });
  let evaluated = false;
  let shaderClock = false;
  // TB4: the scene the directors were last followed in (Edit without Preview evaluates nothing)
  let followedScene: unknown = null;
  // TL13 / TL17: each waiter gets the state of the director it asked about
  type Waiter = { director: TimelineDirectorId | undefined; done: (s: TimelineState) => void };
  let waiters: Waiter[] = [];
  const stateOf = (director: TimelineDirectorId | undefined) =>
    timelineCoreState(core, findTimelineDirectorRun(core, director));
  const answer = () => {
    if (waiters.length === 0) return;
    const w = waiters;
    waiters = [];
    for (const r of w) r.done(stateOf(r.director));
  };

  // RA1: one answer object for every frame (the runner reads it at once; no allocation per frame)
  const result: { clock: ScriptTimeline; seeked: boolean } = {
    clock: null as unknown as ScriptTimeline,
    seeked: false,
  };
  scripts.setTimelineEvaluator((_c, f) => {
    const clock = evaluateTimelineCore(core, ctx.sceneMirror.scene, f.dt, ctx.sceneMirror.seq);
    // CA4 (0037 §3.14, S11): each director's evaluation time (ahead by its audio hold)
    const at = now();
    const list = core.directors;
    for (let i = 0; i < list.length; i++) {
      const d = list[i]!;
      if (d.evalTick !== null) d.evalAt = at + d.holdMs;
    }
    evaluated = true;
    shaderClock = clock !== null;
    setTimelineRenderHost(host, clock);
    const seeked = takeTimelineCoreStartSeeked(core);
    if (!clock) return null;
    result.clock = clock;
    result.seeked = seeked;
    return result;
  });
  const removePre = addClientRenderHost(host, {
    order: SCRIPT_CLIENT_ORDER - 1,
    frame: () => {
      followPlaying();
      evaluated = false;
    },
  });
  const removePost = addClientRenderHost(host, {
    order: SCRIPT_CLIENT_ORDER + 1,
    frame: () => {
      // no evaluation this frame (Edit without Preview, a pending load): shaders on host time
      if (!evaluated && shaderClock) {
        shaderClock = false;
        setTimelineRenderHost(host, null);
      }
      // a frame that did not evaluate (scripts held, a pending load) answers nobody
      if (evaluated) answer();
      // TB4: a scene change (directors added / removed / re-pointed) shows without a read
      const scene = ctx.sceneMirror.scene;
      if (scene !== followedScene) {
        followedScene = scene;
        if (!evaluated) syncTimelineDirectors(core, scene);
      }
      reconcileAudio();
      pusher.update();
    },
  });

  /**
   * RF1: the core follows the editor's Play / Stop before a frame and before a transport / seek
   * acts (a seek issued between Play and its first frame lands on the Play clock). Nothing
   * evaluates any more (Stop, Preview off): the waiters get the state now, not after the timeout.
   */
  const followPlaying = () => {
    if (ctx.playing !== core.playing) scrubs.clear(); // the clocks are dropped
    setTimelineCorePlaying(core, ctx.playing);
    reconcileAudio();
    pusher.update();
    if (!timelineCoreRunning(core)) answer();
  };
  const setPreview = (on: boolean) => {
    const changed = on !== core.preview;
    setTimelineCorePreview(core, on);
    scripts.setPreview(on);
    reconcileAudio();
    // RF1: shown in the app Console (the timeline's other lines go there too)
    if (changed)
      core.warn(
        on
          ? '[timeline] Edit Preview on: the timeline drives the scene in Edit'
          : '[timeline] Edit Preview off: the authored values are back',
      );
    pusher.force();
    if (!timelineCoreRunning(core)) answer();
  };
  const directorOf = (id: TimelineDirectorId | undefined) =>
    timelineCoreDirector(core, ctx.sceneMirror.scene, id);
  // RA1: a read follows the scene's directors too (cheap and allocation-free while unchanged):
  // in Edit nothing else syncs them before Play / Preview, and the transport checks the director
  // with this read before it acts
  const state = (director?: TimelineDirectorId) => timelineCoreState(core, directorOf(director));
  const setTransport = (playing: boolean, director?: TimelineDirectorId) => {
    followPlaying();
    const d = directorOf(director);
    if (d) scrubs.delete(d);
    const ok = setTimelineCoreTransport(d, playing, core.params);
    reconcileAudio();
    pusher.force();
    return ok;
  };
  const wait = (director?: TimelineDirectorId): Promise<TimelineState> =>
    new Promise((resolve) => {
      const t = setTimeout(() => {
        waiters = waiters.filter((w) => w !== waiter);
        resolve(stateOf(director));
      }, TIMELINE_SEEK_WAIT_MS);
      const waiter: Waiter = {
        director,
        done: (s) => {
          clearTimeout(t);
          resolve(s);
        },
      };
      waiters.push(waiter);
    });
  const whenEvaluated = async (): Promise<void> => {
    followPlaying();
    if (timelineCoreRunning(core)) await wait();
  };
  const seek = (to: TimelineSeekTarget): Promise<TimelineState> => {
    followPlaying();
    const d = directorOf(to.director);
    const tick = seekTick(d && { asset: timelineCoreAssetOf(core, d), bound: d.bound }, to);
    if (!d || tick === null) return Promise.resolve(timelineCoreState(core, d));
    // CA4 (0037 §3.8, M2): a scrub step holds the clock (paused: no audio source, no event
    // pass); the release (any seek that is not a scrub step) resumes the state before it
    let resume = false;
    const held = scrubs.get(d);
    if (to.scrub === true) {
      if (d.clock && !held) scrubs.set(d, { clock: d.clock, playing: d.clock.playing });
      if (d.clock) setTimelineClockPlaying(d.clock, false);
    } else if (held) {
      scrubs.delete(d);
      resume = held.playing && held.clock === d.clock;
    }
    const clock = seekTimelineCore(core, d, tick);
    if (resume) setTimelineClockPlaying(d.clock!, true);
    reconcileAudio();
    pusher.force();
    // onSeek once, for the main director only (the evaluating frame reports none)
    if (clock && d === core.directors[0]) scripts.seekTimeline(clock);
    // no clock yet (Play / Preview just turned on): the playhead (Edit) or the Play seek is set
    // and the next frame creates the clock at it; Edit without Preview evaluates nothing
    else if (!clock && !timelineCoreRunning(core))
      return Promise.resolve(timelineCoreState(core, d));
    return wait(to.director);
  };

  endpoint.onCommand('timeline.preview', ({ on }) => setPreview(on === true));
  endpoint.onCommand('timeline.transport', ({ action, director }) => {
    if (action === 'play' || action === 'pause') setTransport(action === 'play', director);
  });
  endpoint.onCommand('timeline.audioMute', ({ muted, director }) => {
    const d = directorOf(director);
    if (!audio || !d) return;
    setTimelineAudioMuted(audio, d, muted === true);
    pusher.update();
  });
  endpoint.handle('timeline.state', (req) => state(req?.director));
  endpoint.handle('timeline.seek', (to) => seek(to ?? {}));
  // TB7b (0029 §6): the params this backend declares now (the Timeline panel's param picker)
  endpoint.handle('params.declared', () => ({
    params: listDeclaredParams({
      registries: [host.post.registry, ctx.runtime?.paramRegistry],
      sets: [{ prefix: 'panic', set: host.panic.set }],
    }),
  }));

  // RB2 (0029 D2): + Key in Play takes the live value (the effective scene the output renders)
  handleLiveEntities(endpoint, () => scripts.view(ctx.sceneMirror).scene);

  // TB4: a new editor link gets the current state (as the other state-like events)
  endpoint.onConnect(() => pusher.force());
  return {
    core,
    state,
    followPlaying,
    setPreview,
    setTransport,
    seek,
    whenEvaluated,
    settled: (mirrorSeq) => {
      followPlaying(); // a Play / Stop before its first frame is not settled yet
      return timelineCoreSettled(core, mirrorSeq);
    },
    restart: () => {
      // RA1: Play / Stop with restart: the switch first, so the Edit playhead is kept (0028 §9)
      followPlaying();
      scrubs.clear();
      restartTimelineCore(core);
      reconcileAudio();
      pusher.force();
    },
    dispose: () => {
      pusher.dispose();
      if (audio) disposeTimelineAudio(audio);
      removePre();
      removePost();
      scripts.setTimelineEvaluator(null);
      scripts.setStampSource(null);
      setTimelineRenderHost(host, null);
      releaseTimelineParams(params);
      answer();
    },
  };
}
