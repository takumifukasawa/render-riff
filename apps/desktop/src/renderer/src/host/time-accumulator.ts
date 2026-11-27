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
 * Pure data + functions (time-accumulator.test.ts).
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

/** Plain state (no class: tree-shaking / minification friendly). Mutated by the functions below. */
export interface TimeAccumulator {
  readonly fixedDt: number;
  readonly maxSteps: number;
  readonly snap: number;
  /** Leftover time below one step (s). */
  acc: number;
  /** Steps run / dropped since creation (stats). */
  totalSteps: number;
  droppedSteps: number;
}

export function createTimeAccumulator(o: TimeAccumulatorOptions = {}): TimeAccumulator {
  const fixedDt = o.fixedDt ?? 1 / 120;
  const maxSteps = o.maxSteps ?? 2;
  if (!(fixedDt > 0)) throw new Error('TimeAccumulator: fixedDt must be > 0');
  if (!Number.isInteger(maxSteps) || maxSteps < 1)
    throw new Error('TimeAccumulator: maxSteps must be an integer >= 1');
  return { fixedDt, maxSteps, snap: o.snap ?? 0.1, acc: 0, totalSteps: 0, droppedSteps: 0 };
}

/** Leftover time below one step, as a fraction of fixedDt (0..1): interpolation weight. */
export function timeAccumulatorAlpha(a: TimeAccumulator): number {
  return Math.min(1, a.acc / a.fixedDt);
}

/** Add `dt` real seconds; returns the steps due now. Negative / NaN dt counts as 0. */
export function execTimeAccumulator(a: TimeAccumulator, dt: number): StepResult {
  let d = Number.isFinite(dt) && dt > 0 ? dt : 0;
  if (a.snap > 0 && d > 0) {
    const k = Math.round(d / a.fixedDt);
    if (k >= 1 && Math.abs(d - k * a.fixedDt) <= a.snap * a.fixedDt) d = k * a.fixedDt;
  }
  a.acc += d;
  let steps = Math.floor((a.acc + EPS) / a.fixedDt);
  a.acc = Math.max(0, a.acc - steps * a.fixedDt);
  let dropped = 0;
  if (steps > a.maxSteps) {
    dropped = steps - a.maxSteps;
    steps = a.maxSteps;
  }
  a.totalSteps += steps;
  a.droppedSteps += dropped;
  return { steps, dropped };
}

/** Forget the leftover time (counters are kept). */
export function resetTimeAccumulator(a: TimeAccumulator): void {
  a.acc = 0;
}
