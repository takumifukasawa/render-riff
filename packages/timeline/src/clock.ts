/**
 * Timeline clock (decision 0028 §6). One clock per director: plain data plus functions, no
 * allocation per step. A frame evaluates `tick`, then the next `stepTimelineClock` advances it:
 * the first step after creation or a seek evaluates the current tick with `dt = 0`.
 */

/** `loop`: `T mod duration` (subtick kept); `hold`: stop at `duration`; `stop`: same, and the layer is removed. */
export type TimelineWrap = 'loop' | 'hold' | 'stop';

/** What the last step did to the playhead; the event pass reads it (`events.ts`). */
export type ClockPass = 'none' | 'start' | 'advance' | 'wrap';

export type TimelineClock = {
  tickResolution: number;
  /** Timeline length in ticks (int32). */
  duration: number;
  wrap: TimelineWrap;
  playing: boolean;
  /** The playhead `T` (float64 ticks): the value to evaluate this frame. */
  tick: number;
  /** `tick` before the last step (for the event pass). */
  prevTick: number;
  /** Seconds the playhead advanced in the last step; 0 on pause, after the end and on a seek frame. */
  dt: number;
  pass: ClockPass;
  /** The clock reached its end under `hold` / `stop` (`playing` is false). */
  ended: boolean;
  /** `wrap === 'stop'` and it ended: the layer is to be removed. */
  stopped: boolean;
  /** The next step only evaluates `tick` (creation, restart or a seek). */
  pending: boolean;
  /** `pending` comes from creation / restart (the start frame fires `[T0, T0]`), not a seek. */
  starting: boolean;
};

/** Largest host dt one step advances (s): a stall must not jump the playhead. */
export const MAX_CLOCK_DT = 0.1;

export function createTimelineClock(
  tickResolution: number,
  duration: number,
  wrap: TimelineWrap = 'hold',
  playing = true,
): TimelineClock {
  return {
    tickResolution,
    duration,
    wrap,
    playing,
    tick: 0,
    prevTick: 0,
    dt: 0,
    pass: 'none',
    ended: false,
    stopped: false,
    pending: true,
    starting: true,
  };
}

/** Restart at tick 0 and play (Restart / Play start). */
export function restartTimelineClock(clock: TimelineClock): void {
  clock.playing = true;
  clock.ended = false;
  clock.stopped = false;
  seekTimelineClock(clock, 0);
  clock.starting = true;
}

/**
 * Jump to `tick` (clamped to `[0, duration]`). The next step evaluates it with `dt = 0` and fires
 * no events. `playing` is unchanged.
 */
export function seekTimelineClock(clock: TimelineClock, tick: number): void {
  const t = Number.isFinite(tick) ? tick : 0;
  clock.tick = t < 0 ? 0 : t > clock.duration ? clock.duration : t;
  clock.prevTick = clock.tick;
  clock.pending = true;
  clock.starting = false;
  clock.ended = false;
  clock.stopped = false;
}

export function setTimelineClockPlaying(clock: TimelineClock, playing: boolean): void {
  clock.playing = playing;
}

/**
 * Advance one frame by host `dtSeconds` (clamped to `[0, MAX_CLOCK_DT]`; non-finite = 0).
 * Read the result from the clock's fields. `dt` is what the playhead advanced: 0 on a pending
 * (creation / restart / seek) frame and while paused or ended; the frame that reaches the end
 * under `hold` / `stop` gets the remainder `(duration - prevTick) / tickResolution` (0028 §6).
 */
export function stepTimelineClock(clock: TimelineClock, dtSeconds: number): void {
  clock.prevTick = clock.tick;
  clock.dt = 0;
  clock.pass = 'none';

  if (clock.pending) {
    clock.pending = false;
    // a start frame fires `[T0, T0]` (a marker at tick 0 fires); a seek frame fires nothing
    clock.pass = clock.starting && clock.playing ? 'start' : 'none';
    clock.starting = false;
    return;
  }
  if (!clock.playing) return;

  const dt = dtSeconds > 0 ? (dtSeconds < MAX_CLOCK_DT ? dtSeconds : MAX_CLOCK_DT) : 0;
  let t = clock.tick + dt * clock.tickResolution;
  const end = clock.duration;
  if (t < end) {
    clock.tick = t;
    clock.dt = dt;
    clock.pass = 'advance';
    return;
  }
  if (clock.wrap === 'loop' && end > 0) {
    t %= end;
    clock.tick = t;
    clock.dt = dt;
    clock.pass = 'wrap';
    return;
  }
  clock.tick = end;
  clock.dt = (end - clock.prevTick) / clock.tickResolution;
  clock.pass = 'advance';
  clock.playing = false;
  clock.ended = true;
  clock.stopped = clock.wrap === 'stop';
}
