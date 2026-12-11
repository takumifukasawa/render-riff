/**
 * The `timelineTime` / `timelineDeltaTime` shader uniforms (TL09, decision 0028): the main
 * director's seconds, one source for every user shader kind (fragment / surface / SDF `Frame`,
 * particle acceleration, VFX update, field update `Params`). The host sets it per frame
 * (`timelineTime` / `timelineDt` on FrameInfo / HostFrame / FrameContext / SimContext); without a
 * main director (null / undefined) each kind reads its own `time` / `dt`. Pure; plain data.
 */

export type TimelineClock = {
  /** Main director seconds. */
  time: number;
  /** Seconds this frame advances the main director. */
  dt: number;
};

export type TimelineUniforms = {
  timelineTime: number;
  timelineDeltaTime: number;
};

/** Optional timeline fields as they sit on FrameInfo / HostFrame / FrameContext / SimContext. */
export type TimelineClockFields = { timelineTime?: number; timelineDt?: number };

/** The clock of `f`, or null when it carries none (both fields must be present and finite). */
export function timelineClockOf(f: TimelineClockFields | null | undefined): TimelineClock | null {
  if (!f) return null;
  const { timelineTime: time, timelineDt: dt } = f;
  if (time === undefined || dt === undefined) return null;
  if (!Number.isFinite(time) || !Number.isFinite(dt)) return null;
  return { time, dt };
}

/**
 * Resolve the two uniforms of one shader kind.
 *
 * - `own`: that kind's `time` and `dt` (the fallback with no timeline).
 * - `timeline`: the main director's clock this frame, or null / undefined.
 * - `step`: for a fixed-step simulation (`count` steps in the frame, this is step `index`): the
 *   frame's timeline dt is split evenly over the steps and step `index` sits `count - 1 - index`
 *   shares before the frame's timeline time, like `sim.time - (steps - 1 - i) * fixedDt` does for
 *   the host clock.
 */
export function resolveTimelineUniforms(
  own: { time: number; dt: number },
  timeline: TimelineClock | null | undefined,
  step?: { index: number; count: number },
): TimelineUniforms {
  if (!timeline) return { timelineTime: own.time, timelineDeltaTime: own.dt };
  if (!step || step.count <= 1)
    return { timelineTime: timeline.time, timelineDeltaTime: timeline.dt };
  const share = timeline.dt / step.count;
  return {
    timelineTime: timeline.time - (step.count - 1 - step.index) * share,
    timelineDeltaTime: share,
  };
}

/** `f`'s timeline fields as a spreadable object (`{}` when it carries none; exact optionals). */
export function timelineFieldsOf(f: TimelineClockFields | null | undefined): TimelineClockFields {
  const c = timelineClockOf(f);
  return c ? { timelineTime: c.time, timelineDt: c.dt } : {};
}
