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
export class RateMeter {
  private readonly times: number[] = [];
  constructor(private readonly windowMs = 1000) {}
  tick(nowMs: number): void {
    this.times.push(nowMs);
    this.trim(nowMs);
  }
  rate(nowMs: number): number {
    this.trim(nowMs);
    return (this.times.length * 1000) / this.windowMs;
  }
  private trim(nowMs: number): void {
    while (this.times.length > 0 && this.times[0]! < nowMs - this.windowMs) this.times.shift();
  }
}

/** Exponential moving average; first sample seeds it. */
export class Ema {
  value: number | null = null;
  constructor(private readonly alpha = 0.2) {}
  add(x: number): number {
    this.value = this.value === null ? x : this.value + this.alpha * (x - this.value);
    return this.value;
  }
}
