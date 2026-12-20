/**
 * Latency = Mac receive time - device send time mapped to the Mac clock.
 * clockOffsetMs = device clock - Mac clock, so a device time t is t - offset on the Mac clock.
 * null when the offset is unknown (before the first pong) or inputs are not finite.
 */
export function computeLatencyMs(
  receivedAtMs: number,
  sentAtDeviceMs: number,
  clockOffsetMs: number | null,
): number | null {
  if (clockOffsetMs === null) return null;
  const v = receivedAtMs - (sentAtDeviceMs - clockOffsetMs);
  return Number.isFinite(v) ? v : null;
}
/** Frames per second over a sliding window of arrival times (ms). */
export type RateMeter = {
  readonly times: number[];
  readonly windowMs: number;
};

export function createRateMeter(windowMs = 1000): RateMeter {
  const self: RateMeter = {
    times: [],
    windowMs,
  };
  return self;
}

export function tickRateMeter(self: RateMeter, nowMs: number): void {
  self.times.push(nowMs);
  trimRateMeter(self, nowMs);
}

export function rateRateMeter(self: RateMeter, nowMs: number): number {
  trimRateMeter(self, nowMs);
  return (self.times.length * 1000) / self.windowMs;
}

function trimRateMeter(self: RateMeter, nowMs: number): void {
  while (self.times.length > 0 && self.times[0]! < nowMs - self.windowMs) self.times.shift();
}
/** Exponential moving average; first sample seeds it. */
export type Ema = {
  value: number | null;
  readonly alpha: number;
};

export function createEma(alpha = 0.2): Ema {
  const self: Ema = {
    value: null,
    alpha,
  };
  return self;
}

export function addEma(self: Ema, x: number): number {
  self.value = self.value === null ? x : self.value + self.alpha * (x - self.value);
  return self.value;
}
