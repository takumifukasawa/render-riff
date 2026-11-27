/**
 * TimeSkipper (decision 0011 #12, Unity's Update side): decides on every display tick (rAF)
 * whether this tick renders. Target = the display rate (`divisor` 1: every tick renders) or an
 * integer divisor of it (`divisor` n: render when n display intervals have passed since the last
 * rendered tick, with half an interval of tolerance so vsync jitter never skips one too many).
 * Time-based: a dropped display frame does not shift the cadence by a whole target interval.
 *
 * Rendered ticks get `time` (s since the first tick, the real clock) and `dt` (real s since the
 * previous RENDERED tick; 0 on the first). Pure: no rAF, no GPU (time-skipper.test.ts).
 */
export interface TimeSkipperOptions {
  /** 1 = display rate; n = every n-th display interval. Integer >= 1. */
  divisor?: number;
  /** First guess of the display interval (ms) before any delta was seen. Default 1000 / 120. */
  initialIntervalMs?: number;
}

export interface SkipDecision {
  render: boolean;
  /** Seconds since the first tick (real elapsed time; valid on skipped ticks too). */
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

export class TimeSkipper {
  private divisor: number;
  private intervalMs: number;
  private startMs: number | null = null;
  private lastTickMs: number | null = null;
  private lastRenderMs: number | null = null;
  /** Ticks seen / rendered / skipped (stats). */
  ticks = 0;
  rendered = 0;
  skipped = 0;

  constructor(o: TimeSkipperOptions = {}) {
    this.divisor = checkDivisor(o.divisor ?? 1);
    this.intervalMs = o.initialIntervalMs ?? 1000 / 120;
  }

  getDivisor(): number {
    return this.divisor;
  }

  setDivisor(n: number): void {
    this.divisor = checkDivisor(n);
  }

  /** Current estimate of the display interval (ms). */
  displayIntervalMs(): number {
    return this.intervalMs;
  }

  /** Target interval between rendered ticks (ms). */
  targetIntervalMs(): number {
    return this.intervalMs * this.divisor;
  }

  tick(nowMs: number): SkipDecision {
    this.ticks++;
    const first = this.startMs === null;
    if (first) this.startMs = nowMs;
    if (this.lastTickMs !== null) {
      const d = nowMs - this.lastTickMs;
      if (d > 0 && d <= MAX_INTERVAL_MS) this.intervalMs += (d - this.intervalMs) * EMA;
    }
    this.lastTickMs = nowMs;
    const time = (nowMs - this.startMs!) / 1000;
    const since = this.lastRenderMs === null ? null : nowMs - this.lastRenderMs;
    const render =
      since === null ||
      this.divisor === 1 ||
      since >= this.targetIntervalMs() - this.intervalMs / 2;
    if (!render) {
      this.skipped++;
      return { render: false, time, dt: 0, first };
    }
    this.rendered++;
    this.lastRenderMs = nowMs;
    return { render: true, time, dt: since === null ? 0 : Math.max(0, since) / 1000, first };
  }

  /** Forget the clock (the next tick is a first tick again); the divisor is kept. */
  reset(): void {
    this.startMs = null;
    this.lastTickMs = null;
    this.lastRenderMs = null;
  }
}
