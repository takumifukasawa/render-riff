/**
 * TL08 (decision 0028 §6 / §8 / §9): the engine service's timeline runtime. The decisions live in
 * ./timeline-core.ts (plain functions, vitest); this wires them:
 *
 * - the script runner's timeline evaluation (every runner frame of Play, and of Edit while
 *   Preview is on): the main director's clock steps, its values go into the runner's timeline
 *   layer, its seconds / dt into the shaders (`setTimelineRenderHost`; null without a director);
 * - Play / Stop followed from `ctx.playing` before each frame; Restart through `restart()`;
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
    return clock ? { clock } : null;
  });
  const removePre = addClientRenderHost(host, {
    order: SCRIPT_CLIENT_ORDER - 1,
    frame: () => {
      setTimelineCorePlaying(core, ctx.playing);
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

  const setPreview = (on: boolean) => {
    setTimelineCorePreview(core, on);
    scripts.setPreview(on);
    console.info(`[engine] timeline.preview: ${on ? 'on' : 'off'}`);
  };
  const setTransport = (playing: boolean) => setTimelineCoreTransport(core, playing);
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
    if (timelineCoreRunning(core)) await wait();
  };
  const seek = (to: TimelineSeekTarget): Promise<TimelineState> => {
    const tick = seekTick(core, to);
    if (tick === null) return Promise.resolve(timelineCoreState(core));
    const clock = seekTimelineCore(core, tick);
    if (clock)
      scripts.seekTimeline(clock); // onSeek once (the evaluating frame reports none)
    // no clock yet (Preview just turned on): the playhead is set and the next frame creates the
    // clock at it; Edit without Preview evaluates nothing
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
    settled: (mirrorSeq) => timelineCoreSettled(core, mirrorSeq),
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
