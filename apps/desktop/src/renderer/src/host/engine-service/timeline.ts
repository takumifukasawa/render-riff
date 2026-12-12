/**
 * TL08 (decision 0028 §6 / §8 / §9): the engine service's timeline runtime. The decisions live in
 * ./timeline-core.ts (plain functions, vitest); this wires them:
 *
 * - the script runner's timeline evaluation (every runner frame of Play, and of Edit while
 *   Preview is on): the main director's clock steps, its values go into the runner's timeline
 *   layer, its seconds / dt into the shaders (`setTimelineRenderHost`; null without a director);
 * - Play / Stop followed from `ctx.playing` before each frame and before a transport / seek /
 *   wait acts (RF1); Restart through `restart()`;
 * - the project's timeline files (TL07 snapshots; an older seq is dropped; a change rebinds);
 * - the transport: `timeline.preview` / `timeline.transport` commands, `timeline.state` /
 *   `timeline.seek` requests (seek answers after the frame that evaluated it).
 *
 * Panic Safe needs nothing here: the runner holds the project's definitions (no project
 * `onTimeline`), the evaluation keeps running.
 */
import type { TimelineFilesApi } from '../../../../shared/preload-api';
import type { TimelineSnapshot } from '../../../../shared/timeline-files';
import type { TimelineSeekTarget, TimelineState } from '../protocol';
import { addClientRenderHost, setTimelineRenderHost, type RenderHost } from '../render-host';
import { SCRIPT_CLIENT_ORDER, type ScriptOutput } from '../script-output';
import type { EngineContext } from './context';
import {
  createTimelineCore,
  evaluateTimelineCore,
  restartTimelineCore,
  seekTimelineCore,
  takeTimelineCoreStartSeeked,
  setTimelineCorePlaying,
  setTimelineCorePreview,
  setTimelineCoreTransport,
  setTimelineSnapshot,
  timelineCoreRunning,
  timelineCoreSettled,
  timelineCoreState,
  type TimelineCore,
} from './timeline-core';

/** A seek's answer waits at most this long for a frame that evaluates it (no frames: hidden). */
export const TIMELINE_SEEK_WAIT_MS = 1000;

export type TimelineDeps = {
  host: RenderHost;
  scripts: ScriptOutput;
  /** TL07: the project's timeline files (absent: no project; nothing is evaluated). */
  api: TimelineFilesApi | undefined;
};

export type TimelineFeature = {
  readonly core: TimelineCore;
  /** `timeline.state` now. */
  state(): TimelineState;
  /** Edit Preview on / off (0028 §9). */
  setPreview(on: boolean): void;
  /** Transport play / pause of the main director's clock; false: no clock now. */
  setTransport(playing: boolean): boolean;
  /** Seek the main director; resolves after the frame that evaluated it (its seq). */
  seek(to: TimelineSeekTarget): Promise<TimelineState>;
  /**
   * TL13: resolves after the next frame that evaluated the timeline (at once in Edit without
   * Preview; at most `TIMELINE_SEEK_WAIT_MS`): a transport / Preview change has shown by
   * then, and `timeline.state` carries that frame's seq.
   */
  whenEvaluated(): Promise<void>;
  /** TL13: the live scene of mirror revision `mirrorSeq` already carries the timeline values. */
  settled(mirrorSeq: number | null): boolean;
  /** C403 / Play with restart: the clock back to 0 (after the runner's restart). */
  restart(): void;
  /** Reads the timeline files and follows their snapshots. */
  start(): void;
  dispose(): void;
};

/** The tick `to` names (`tick`, else `frame`, else `seconds`); null when it names none / no timeline. */
export function seekTick(core: TimelineCore, to: TimelineSeekTarget): number | null {
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (num(to.tick)) return to.tick;
  const tpf = core.bound?.ticksPerFrame;
  if (num(to.frame) && tpf) return to.frame * tpf;
  const res = core.asset?.tickResolution;
  if (num(to.seconds) && res) return to.seconds * res;
  return null;
}

export function createTimeline(ctx: EngineContext, deps: TimelineDeps): TimelineFeature {
  const { endpoint } = ctx;
  const { host, scripts, api } = deps;
  const core = createTimelineCore(scripts.timelineLayer(), (message) => {
    console.warn(message);
    endpoint.emit({ type: 'script.warn', message });
  });
  let evaluated = false;
  let shaderClock = false;
  let waiters: ((s: TimelineState) => void)[] = [];
  const answer = () => {
    if (waiters.length === 0) return;
    const s = timelineCoreState(core);
    const w = waiters;
    waiters = [];
    for (const r of w) r(s);
  };

  scripts.setTimelineEvaluator((_c, f) => {
    const clock = evaluateTimelineCore(core, ctx.sceneMirror.scene, f.dt, ctx.sceneMirror.seq);
    evaluated = true;
    shaderClock = clock !== null;
    setTimelineRenderHost(host, clock);
    const seeked = takeTimelineCoreStartSeeked(core);
    return clock ? (seeked ? { clock, seeked } : { clock }) : null;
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
    },
  });

  /**
   * RF1: the core follows the editor's Play / Stop before a frame and before a transport / seek
   * acts (a seek issued between Play and its first frame lands on the Play clock). Nothing
   * evaluates any more (Stop, Preview off): the waiters get the state now, not after the timeout.
   */
  const followPlaying = () => {
    setTimelineCorePlaying(core, ctx.playing);
    if (!timelineCoreRunning(core)) answer();
  };
  const setPreview = (on: boolean) => {
    const changed = on !== core.preview;
    setTimelineCorePreview(core, on);
    scripts.setPreview(on);
    // RF1: shown in the app Console (the timeline's other lines go there too)
    if (changed)
      core.warn(
        on
          ? '[timeline] Edit Preview on: the timeline drives the scene in Edit'
          : '[timeline] Edit Preview off: the authored values are back',
      );
    if (!timelineCoreRunning(core)) answer();
  };
  const setTransport = (playing: boolean) => {
    followPlaying();
    return setTimelineCoreTransport(core, playing);
  };
  const wait = (): Promise<TimelineState> =>
    new Promise((resolve) => {
      const t = setTimeout(() => {
        waiters = waiters.filter((w) => w !== done);
        resolve(timelineCoreState(core));
      }, TIMELINE_SEEK_WAIT_MS);
      const done = (s: TimelineState) => {
        clearTimeout(t);
        resolve(s);
      };
      waiters.push(done);
    });
  const whenEvaluated = async (): Promise<void> => {
    followPlaying();
    if (timelineCoreRunning(core)) await wait();
  };
  const seek = (to: TimelineSeekTarget): Promise<TimelineState> => {
    followPlaying();
    const tick = seekTick(core, to);
    if (tick === null) return Promise.resolve(timelineCoreState(core));
    const clock = seekTimelineCore(core, tick, ctx.sceneMirror.scene);
    if (clock)
      scripts.seekTimeline(clock); // onSeek once (the evaluating frame reports none)
    // no clock yet (Play / Preview just turned on): the playhead (Edit) or the Play seek is set
    // and the next frame creates the clock at it; Edit without Preview evaluates nothing
    else if (!timelineCoreRunning(core)) return Promise.resolve(timelineCoreState(core));
    return wait();
  };

  endpoint.onCommand('timeline.preview', ({ on }) => setPreview(on === true));
  endpoint.onCommand('timeline.transport', ({ action }) => {
    if (action === 'play' || action === 'pause') setTransport(action === 'play');
  });
  endpoint.handle('timeline.state', () => timelineCoreState(core));
  endpoint.handle('timeline.seek', (to) => seek(to ?? {}));

  let off: (() => void) | null = null;
  const take = (snap: TimelineSnapshot) => {
    if (setTimelineSnapshot(core, snap))
      console.info(`[engine] timelines: snapshot ${snap.seq} (${snap.timelines.length} files)`);
  };
  return {
    core,
    state: () => timelineCoreState(core),
    setPreview,
    setTransport,
    seek,
    whenEvaluated,
    settled: (mirrorSeq) => {
      followPlaying(); // a Play / Stop before its first frame is not settled yet
      return timelineCoreSettled(core, mirrorSeq);
    },
    restart: () => restartTimelineCore(core),
    start: () => {
      if (!api) return;
      off = api.onSnapshot(take);
      api
        .get()
        .then(take, (e: unknown) =>
          core.warn(`[timeline] the timeline files could not be read: ${String(e)}`),
        );
    },
    dispose: () => {
      off?.();
      removePre();
      removePost();
      scripts.setTimelineEvaluator(null);
      setTimelineRenderHost(host, null);
      answer();
    },
  };
}
