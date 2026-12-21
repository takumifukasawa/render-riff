/**
 * TimeSkipper (decision 0011 #12, Unity's Update side): decides on every display tick (rAF)
 * whether this tick renders. Target = the display rate (`divisor` 1: every tick renders) or an
 * integer divisor of it (`divisor` n: render when n display intervals have passed since the last
 * rendered tick, with half an interval of tolerance so vsync jitter never skips one too many).
 * Time-based: a dropped display frame does not shift the cadence by a whole target interval.
 *
 * Rendered ticks get `time` (s since the first tick, the real clock) and `dt` (real s since the
 * previous RENDERED tick; 0 on the first). Pure data + functions: no rAF, no GPU (time-skipper.test.ts).
 */
export interface TimeSkipperOptions {
  /** 1 = display rate; n = every n-th display interval. Integer >= 1. */
  divisor?: number;
  /** First guess of the display interval (ms) before any delta was seen. Default 1000 / 120. */
  initialIntervalMs?: number;
}

/** A rendered tick. */
export interface SkipDecision {
  /** Seconds since the first tick (real elapsed time). */
  time: number;
  /** Real seconds since the previous rendered tick (0 on the first rendered tick). */
  dt: number;
  /** True on the very first tick. */
  first: boolean;
}

/** Deltas above this (ms) are stalls, not display intervals: they do not move the estimate. */
const MAX_INTERVAL_MS = 100;
/** Weight of a new delta in the display-interval estimate. */
const EMA = 0.1;

function checkDivisor(n: number): number {
  if (!Number.isInteger(n) || n < 1)
    throw new Error(`TimeSkipper: divisor must be an integer >= 1 (got ${n})`);
  return n;
}

/** Plain state (no class: tree-shaking / minification friendly). Mutated by the functions below. */
export interface TimeSkipper {
  divisor: number;
  /** Current estimate of the display interval (ms). */
  intervalMs: number;
  startMs: number | null;
  /** C403 Restart: the next tick is time 0 again (not a first tick: dt and the cadence continue). */
  restartPending: boolean;
  lastTickMs: number | null;
  lastRenderMs: number | null;
  /** Ticks seen / rendered / skipped (stats). */
  ticks: number;
  rendered: number;
  skipped: number;
}

export function createTimeSkipper(o: TimeSkipperOptions = {}): TimeSkipper {
  return {
    divisor: checkDivisor(o.divisor ?? 1),
    intervalMs: o.initialIntervalMs ?? 1000 / 120,
    startMs: null,
    restartPending: false,
    lastTickMs: null,
    lastRenderMs: null,
    ticks: 0,
    rendered: 0,
    skipped: 0,
  };
}

export function setTimeSkipperDivisor(s: TimeSkipper, n: number): void {
  s.divisor = checkDivisor(n);
}

/** Target interval between rendered ticks (ms). */
export function timeSkipperTargetMs(s: Pick<TimeSkipper, 'intervalMs' | 'divisor'>): number {
  return s.intervalMs * s.divisor;
}

/**
 * One display tick at `nowMs`. Returns the rendered frame's time / dt, or null when this tick
 * is skipped (the divisor's interval has not been reached yet).
 */
export function execTimeSkipper(s: TimeSkipper, nowMs: number): SkipDecision | null {
  s.ticks++;
  const first = s.startMs === null;
  if (s.startMs === null || s.restartPending) s.startMs = nowMs;
  s.restartPending = false;
  if (s.lastTickMs !== null) {
    const d = nowMs - s.lastTickMs;
    if (d > 0 && d <= MAX_INTERVAL_MS) s.intervalMs += (d - s.intervalMs) * EMA;
  }
  s.lastTickMs = nowMs;
  const time = (nowMs - s.startMs) / 1000;
  const since = s.lastRenderMs === null ? null : nowMs - s.lastRenderMs;
  const render =
    since === null || s.divisor === 1 || since >= timeSkipperTargetMs(s) - s.intervalMs / 2;
  if (!render) {
    s.skipped++;
    return null;
  }
  s.rendered++;
  s.lastRenderMs = nowMs;
  return { time, dt: since === null ? 0 : Math.max(0, since) / 1000, first };
}

/** Forget the clock (the next tick is a first tick again); the divisor and stats are kept. */
export function resetTimeSkipper(s: TimeSkipper): void {
  s.startMs = null;
  s.lastTickMs = null;
  s.lastRenderMs = null;
}

/**
 * C403 Restart: the clock starts again at 0 on the next tick. Unlike `resetTimeSkipper` it is not
 * a first tick: the real dt since the previous rendered tick and the divisor cadence continue, so
 * the frame after a restart is an ordinary frame (no hitch).
 */
export function restartTimeSkipper(s: TimeSkipper): void {
  s.restartPending = true;
}
