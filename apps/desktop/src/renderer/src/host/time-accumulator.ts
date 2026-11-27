/**
 * TimeAccumulator (decision 0011 #12, Unity's FixedUpdate side): turns real elapsed time into a
 * whole number of fixed simulation steps. Simulation (VFX lanes, the field, the free-particles
 * compute) depends on `fixedDt` only, never on the frame's real dt.
 *
 * - Catch-up is bounded: at most `maxSteps` (default 2) steps per frame; steps beyond that are
 *   DROPPED (the simulation runs slower after a stall instead of spiralling) and counted.
 * - Vsync snap: a frame delta within `snap * fixedDt` of a whole multiple of `fixedDt` counts as
 *   exactly that multiple, so a display running at (a multiple of) the step rate gets a steady
 *   1 (or k) steps per frame instead of 0 / 2 flicker from timestamp jitter.
 *
 * Pure (time-accumulator.test.ts).
 */
export interface TimeAccumulatorOptions {
  /** Fixed step (s). Default 1 / 120. */
  fixedDt?: number;
  /** Most steps one frame may take (catch-up cap). Default 2. */
  maxSteps?: number;
  /** Snap tolerance as a fraction of fixedDt (0 = off). Default 0.1. */
  snap?: number;
}

export interface StepResult {
  /** Steps to run this frame (0..maxSteps). */
  steps: number;
  /** Steps dropped this frame by the catch-up cap. */
  dropped: number;
}

/** Float slack when dividing the accumulated time into steps. */
const EPS = 1e-9;

export class TimeAccumulator {
  readonly fixedDt: number;
  readonly maxSteps: number;
  private readonly snap: number;
  private acc = 0;
  /** Steps run / dropped since construction (stats). */
  totalSteps = 0;
  droppedSteps = 0;

  constructor(o: TimeAccumulatorOptions = {}) {
    this.fixedDt = o.fixedDt ?? 1 / 120;
    this.maxSteps = o.maxSteps ?? 2;
    this.snap = o.snap ?? 0.1;
    if (!(this.fixedDt > 0)) throw new Error('TimeAccumulator: fixedDt must be > 0');
    if (!Number.isInteger(this.maxSteps) || this.maxSteps < 1)
      throw new Error('TimeAccumulator: maxSteps must be an integer >= 1');
  }

  /** Leftover time below one step, as a fraction of fixedDt (0..1): interpolation weight. */
  alpha(): number {
    return Math.min(1, this.acc / this.fixedDt);
  }

  /** Add `dt` real seconds; returns the steps due now. Negative / NaN dt counts as 0. */
  advance(dt: number): StepResult {
    let d = Number.isFinite(dt) && dt > 0 ? dt : 0;
    if (this.snap > 0 && d > 0) {
      const k = Math.round(d / this.fixedDt);
      if (k >= 1 && Math.abs(d - k * this.fixedDt) <= this.snap * this.fixedDt)
        d = k * this.fixedDt;
    }
    this.acc += d;
    let steps = Math.floor((this.acc + EPS) / this.fixedDt);
    this.acc = Math.max(0, this.acc - steps * this.fixedDt);
    let dropped = 0;
    if (steps > this.maxSteps) {
      dropped = steps - this.maxSteps;
      steps = this.maxSteps;
    }
    this.totalSteps += steps;
    this.droppedSteps += dropped;
    return { steps, dropped };
  }

  /** Forget the leftover time (counters are kept). */
  reset(): void {
    this.acc = 0;
  }
}
