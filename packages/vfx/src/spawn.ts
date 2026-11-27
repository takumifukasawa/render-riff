/**
 * Spawn-count math and the lane sleep timer (pure; decision 0008: rate = base x Throttle^2,
 * lanes sleep when Throttle <= 0.01 for 1 s).
 *
 * The CPU computes the *request*; the GPU prepare kernel caps it by the exact free-slot count
 * (`min(request, dead)`, same as `spawnCountPerFrame`'s cap) because the CPU only sees alive
 * counts through a throttled, late readback.
 */

export const SLEEP_THRESHOLD = 0.01;
export const SLEEP_AFTER_S = 1;

export const clamp01 = (v: number): number => (v > 0 ? (v < 1 ? v : 1) : 0);

/** round(baseRate * Throttle^2 * dt), capped by the free slots. */
export function spawnCountPerFrame(
  baseRate: number,
  throttle: number,
  dt: number,
  freeSlots: number,
): number {
  const t = clamp01(throttle);
  const n = Math.round(Math.max(0, baseRate) * t * t * Math.max(0, dt));
  return Math.max(0, Math.min(n, Math.floor(freeSlots)));
}

/** Per refresh burst (trigger = captureBurst): round(base * Throttle^2), capped by free slots. */
export function burstCount(base: number, throttle: number, freeSlots: number): number {
  const t = clamp01(throttle);
  return Math.max(0, Math.min(Math.round(Math.max(0, base) * t * t), Math.floor(freeSlots)));
}
/**
 * `spawnCountPerFrame` with the rounding remainder carried to the next frame, so low rates
 * still spawn (10/s at 60 fps would round to 0 every frame). Over many frames the total equals
 * round(baseRate * Throttle^2 * sum(dt)) within one particle.
 */
export type RateAccumulator = {
  carry: number;
};

export function createRateAccumulator(): RateAccumulator {
  const self: RateAccumulator = {
    carry: 0,
  };
  return self;
}

export function nextRateAccumulator(
  self: RateAccumulator,
  baseRate: number,
  throttle: number,
  dt: number,
  freeSlots: number,
): number {
  const t = clamp01(throttle);
  const want = Math.max(0, baseRate) * t * t * Math.max(0, dt) + self.carry;
  const n = Math.max(0, Math.round(want));
  self.carry = want - n;
  const capped = Math.min(n, Math.max(0, Math.floor(freeSlots)));
  if (capped < n) self.carry = 0; // full: do not bank a backlog
  return capped;
}

export function resetRateAccumulator(self: RateAccumulator): void {
  self.carry = 0;
}
/**
 * Sleeping = Throttle has been <= SLEEP_THRESHOLD for SLEEP_AFTER_S seconds (no dispatch, no
 * draw). Waking is immediate. Starts asleep (lanes default to off).
 */
export type SleepTimer = {
  low: number;
};

export function createSleepTimer(startAsleep = true): SleepTimer {
  const self: SleepTimer = {
    low: startAsleep ? SLEEP_AFTER_S : 0,
  };
  return self;
}

export function updateSleepTimer(self: SleepTimer, throttle: number, dt: number): boolean {
  if (throttle > SLEEP_THRESHOLD) self.low = 0;
  else self.low = Math.min(SLEEP_AFTER_S, self.low + Math.max(0, dt));
  return sleepingSleepTimer(self);
}

export function sleepingSleepTimer(self: SleepTimer): boolean {
  return self.low >= SLEEP_AFTER_S;
}
