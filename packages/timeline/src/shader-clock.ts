/**
 * The main director's clock as the shaders and the host frame see it (decision 0030 X1-6):
 * `{ time, dt }` seconds, plus the optional `timelineTime` / `timelineDt` fields it travels in on
 * FrameInfo / HostFrame / FrameContext / SimContext. Not the playhead `TimelineClock` of
 * `clock.ts` (ticks, wrap, event pass state): this one is its per-frame output in seconds.
 * `@render-riff/gpu-pass` keeps a structurally identical copy (it stays dependency-free); the
 * assignability is pinned by `host/timeline-clock-types.test.ts`. Pure; plain data.
 */

/** Main director seconds for one frame. */
export type TimelineShaderClock = {
  /** Main director seconds. */
  time: number;
  /** Seconds this frame advances the main director. */
  dt: number;
};

/** Optional timeline fields as they sit on FrameInfo / HostFrame / FrameContext / SimContext. */
export type TimelineClockFields = { timelineTime?: number; timelineDt?: number };

/** `c` as spreadable frame fields (`{}` for none; exact optionals). */
export function timelineFieldsOfClock(
  c: TimelineShaderClock | null | undefined,
): TimelineClockFields {
  return c ? { timelineTime: c.time, timelineDt: c.dt } : {};
}

/** `f`'s timeline fields as a spreadable object (`{}` unless both are present and finite). */
export function timelineFieldsOf(f: TimelineClockFields | null | undefined): TimelineClockFields {
  if (!f) return {};
  const { timelineTime: time, timelineDt: dt } = f;
  if (time === undefined || dt === undefined) return {};
  if (!Number.isFinite(time) || !Number.isFinite(dt)) return {};
  return { timelineTime: time, timelineDt: dt };
}
