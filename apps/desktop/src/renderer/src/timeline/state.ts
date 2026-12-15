/**
 * TB4 (decision 0029 §5): the editor's view of the output's `timeline.state` push event. The
 * engine client caches the latest event (`useEngineEvent('timeline.state')`); this module reads
 * the state of one director from it and interpolates the playhead: while the director's clock
 * advances, the seconds go on locally from the event's `at`, and each new event corrects them.
 * Wrap / hold is computed here (the event carries `wrap`, `duration`, `tickResolution`).
 * Plain data + functions; no `render-host` / engine import.
 */
import { useMemo } from 'react';
import { useEngineEvent } from '../host/engine-client';
import type { TimelineDirectorState, TimelineStateEvent } from '../host/protocol';

/** One director's last state, with the event's own fields it was made with. */
export type TimelineDirectorView = {
  director: TimelineDirectorState;
  previewing: boolean;
  /**
   * Wall clock (ms) the director's tick belongs to: its `evalAt` (CA4, 0037 §3.14: the
   * evaluation, ahead by the audio hold so the playhead waits too), else the event's `at`.
   */
  at: number;
};

/** The state of director `entity` / `component` in `event` (null: no event yet, or not an enabled director). */
export function timelineDirectorView(
  event: TimelineStateEvent | null,
  entity: string,
  component: string,
): TimelineDirectorView | null {
  if (!event) return null;
  const director = event.directors.find((d) => d.entity === entity && d.component === component);
  return director
    ? { director, previewing: event.previewing, at: director.evalAt || event.at }
    : null;
}

/**
 * The playhead (ticks) at wall-clock time `now` (ms): the event's tick while the clock is paused,
 * else advanced by the elapsed time and wrapped (`loop`) or held at the end (`hold` / `stop`).
 * `now` before `at` (clock skew) does not move it back.
 */
export function playheadTick(view: TimelineDirectorView, now: number): number {
  const d = view.director;
  if (!d.playing || d.tickResolution <= 0) return d.tick;
  const ticks = d.tick + (Math.max(0, now - view.at) / 1000) * d.tickResolution;
  if (d.duration <= 0) return ticks;
  if (d.wrap === 'loop') return ticks % d.duration;
  return Math.min(ticks, d.duration);
}

/** The playhead in seconds at `now` (0 while the timeline is unknown). */
export function playheadSeconds(view: TimelineDirectorView, now: number): number {
  const res = view.director.tickResolution;
  return res > 0 ? playheadTick(view, now) / res : 0;
}

/** React: the latest state of one director (re-renders on every pushed event). */
export function useTimelineDirector(
  entity: string,
  component: string,
): TimelineDirectorView | null {
  const event = useEngineEvent('timeline.state');
  return useMemo(() => timelineDirectorView(event, entity, component), [event, entity, component]);
}
