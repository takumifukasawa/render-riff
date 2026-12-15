/**
 * TB4 (decision 0029 §5): the `timeline.state` push event. Plain functions over the timeline core
 * (X1: no `render-host` import; `timeline.ts` wires the endpoint, the clock and the frames).
 *
 * The output sends the event on every change (Preview, transport, seek, directors, Play / Stop)
 * and every `TIMELINE_PUSH_MS` while some director's clock advances; nothing while idle. The
 * editor interpolates the playhead from each director's `evalAt` (CA4; else the event's `at`). A
 * change of a director's clock source or audio state pushes at once (0037 §3.14).
 */
import type { TimelineAudioStatus, TimelineDirectorState, TimelineStateEvent } from '../protocol';
import { timelineDirectorWrap } from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import type { TimelineCore, TimelineDirectorRun } from './timeline-core';
import { timelineCoreRunning } from './timeline-core';

/** The interval of the event while a clock runs (ms). */
export const TIMELINE_PUSH_MS = 250;

/** `at` of an event made now (wall clock, ms). */
export const wallClockNow = (): number => performance.timeOrigin + performance.now();

/** One director's fields of the event (`out` is reused by the change check; a push copies). */
function directorFields(
  core: TimelineCore,
  d: TimelineDirectorRun,
  out: TimelineDirectorState,
): TimelineDirectorState {
  const c = d.clock;
  const name = typeof d.data['timeline'] === 'string' ? d.data['timeline'] : '';
  // the file of the director's current name first (an Edit rename is not bound until a frame)
  const f = core.files.get(name);
  const asset: TimelineAsset | null = f?.status === 'ok' ? f.timeline : d.asset;
  out.entity = d.entity;
  out.component = d.component;
  out.timeline = name;
  out.tick = c ? c.tick : core.playing ? 0 : d.editTick;
  out.playing = c !== null && c.playing && timelineCoreRunning(core);
  out.wrap = timelineDirectorWrap(d.data);
  out.duration = asset ? asset.duration : 0;
  out.tickResolution = asset ? asset.tickResolution : 0;
  // CA4 (0037 §3.14): the clock source, the audio state and the evaluation's wall time (ahead by
  // the audio hold: the editor's playhead waits too)
  out.clock = d.clockKind;
  out.audio = d.audio;
  if (d.evalAt > 0) out.evalAt = d.evalAt;
  else delete out.evalAt;
  return out;
}

/** The event now (`at` given). */
export function timelineCorePushEvent(core: TimelineCore, at: number): TimelineStateEvent {
  const directors = core.directors.map((d) => directorFields(core, d, {} as TimelineDirectorState));
  return {
    previewing: core.preview,
    playing: directors.some((d) => d.playing),
    seq: core.seq,
    at,
    directors,
  };
}

const sameAudio = (a: TimelineAudioStatus | undefined, b: TimelineAudioStatus | undefined) =>
  a === b ||
  (a?.state === b?.state && a?.reason === b?.reason && (a?.muted ?? false) === (b?.muted ?? false));

/** Whether the core differs from `last` in anything but the tick of a playing clock (the editor extrapolates that). */
export function timelineCoreChanged(core: TimelineCore, last: TimelineStateEvent | null): boolean {
  if (!last) return true;
  if (last.previewing !== core.preview) return true;
  const list = core.directors;
  if (last.directors.length !== list.length) return true;
  const scratch = {} as TimelineDirectorState;
  for (let i = 0; i < list.length; i++) {
    const a = last.directors[i]!;
    const b = directorFields(core, list[i]!, scratch);
    if (
      a.entity !== b.entity ||
      a.component !== b.component ||
      a.timeline !== b.timeline ||
      a.playing !== b.playing ||
      a.wrap !== b.wrap ||
      a.duration !== b.duration ||
      a.tickResolution !== b.tickResolution ||
      a.clock !== b.clock ||
      !sameAudio(a.audio, b.audio) ||
      (!b.playing && a.tick !== b.tick) ||
      // CA4 (0037 §3.3): an audio hold began / ended (`evalAt` ahead of the push = held)
      list[i]!.holdMs > 0 !== (a.evalAt ?? 0) > last.at
    )
      return true;
  }
  return false;
}

/** Whether some director's clock advances now. */
export function timelineCoreClockRuns(core: TimelineCore): boolean {
  if (!timelineCoreRunning(core)) return false;
  for (const d of core.directors) if (d.clock?.playing) return true;
  return false;
}

export type TimelinePusherDeps = {
  core: TimelineCore;
  emit: (event: TimelineStateEvent & { type: 'timeline.state' }) => void;
  now?: () => number;
  setInterval?: (cb: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
};

export type TimelinePusher = {
  /** Push when something but a running tick changed; start / stop the 250 ms timer. */
  update(): void;
  /** Push now (a seek, a restart, a new link) and manage the timer. */
  force(): void;
  dispose(): void;
};

export function createTimelinePusher(deps: TimelinePusherDeps): TimelinePusher {
  const { core, emit } = deps;
  const now = deps.now ?? wallClockNow;
  const setTimer = deps.setInterval ?? ((cb, ms) => setInterval(cb, ms));
  const clearTimer = deps.clearInterval ?? ((id) => clearInterval(id as number));
  let last: TimelineStateEvent | null = null;
  let timer: unknown = null;
  const push = () => {
    last = timelineCorePushEvent(core, now());
    emit({ type: 'timeline.state', ...last });
  };
  const manageTimer = () => {
    const runs = timelineCoreClockRuns(core);
    if (runs && timer === null) timer = setTimer(push, TIMELINE_PUSH_MS);
    else if (!runs && timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };
  return {
    update: () => {
      if (timelineCoreChanged(core, last)) push();
      manageTimer();
    },
    force: () => {
      push();
      manageTimer();
    },
    dispose: () => {
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
