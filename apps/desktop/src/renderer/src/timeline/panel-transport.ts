/**
 * EDITOR window (TB7c, decision 0029 §5 / §7): the Timeline panel toolbar's transport on the
 * director the panel shows, through the `timeline.*` transport (`timeline.play` / `pause` /
 * `seek`, api/timeline-transport.ts). Seeks are sent without waiting for answers (at most one per
 * animation frame while scrubbing, the caller's throttle); a refusal comes back as one line.
 * Plain data + functions.
 */
import type { TimelineDirectorParam } from '../../../shared/api/methods-timeline';
import { playTimeline, seekTimeline, type TimelineTransport } from '../api/timeline-transport';

export type PanelTransport = {
  /**
   * Seek the director to `tick` (the panel snaps to display frames first). CA4 (0037 §3.8):
   * `scrub` true = a step of a ruler drag (the output holds the director: silent, no events);
   * false = the drag's release (resumes the state from before). Absent: a one-shot seek.
   */
  seek(tick: number, scrub?: boolean): void;
  /** Play (true) or pause (false) the director's clock. */
  play(playing: boolean): void;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createPanelTransport(
  transport: () => TimelineTransport,
  director: TimelineDirectorParam,
  report: (problem: string | null) => void,
): PanelTransport {
  const d = { entity: director.entity, component: director.component };
  const fail = (e: unknown) => report(message(e));
  return {
    seek: (tick, scrub) =>
      void seekTimeline(transport(), {
        tick,
        director: d,
        ...(scrub !== undefined ? { scrub } : {}),
      }).catch(fail),
    play: (playing) => void playTimeline(transport(), playing, { director: d }).catch(fail),
  };
}

/** The frame `delta` display frames from `tick`, kept inside [0, duration] (ticks out). */
export function stepTick(tick: number, delta: number, tpf: number, duration: number): number {
  const frame = Math.round(tick / tpf) + delta;
  return Math.max(0, Math.min(Math.floor(duration / tpf), frame)) * tpf;
}
