/**
 * One ping/pong exchange. t0 / t3: local (Mac) clock when the ping was sent / the pong received.
 * t1 / t2: remote (device) clock when the ping was received / the pong sent. All in ms.
 */
export interface ClockSample {
  t0: number;
  t1: number;
  t2: number;
  t3: number;
}

export interface ClockEstimate {
  /** remote - local, ms. local time of a remote timestamp r is `r - offset`. */
  offset: number;
  /** Network round trip of the chosen sample, ms. */
  rtt: number;
  /** Number of usable samples considered. */
  samples: number;
}

/**
 * NTP-style estimate: offset = ((t1 - t0) + (t2 - t3)) / 2, rtt = (t3 - t0) - (t2 - t1).
 * Uses the sample with the smallest rtt (least queueing, least asymmetry). Samples with
 * t3 < t0 or t2 < t1 are ignored. Returns null when nothing usable is left.
 */
export function estimateClockOffset(samples: readonly ClockSample[]): ClockEstimate | null {
  let best: { offset: number; rtt: number } | null = null;
  let n = 0;
  for (const s of samples) {
    if (!(s.t3 >= s.t0 && s.t2 >= s.t1)) continue;
    const rtt = s.t3 - s.t0 - (s.t2 - s.t1);
    if (rtt < 0) continue;
    n++;
    if (best === null || rtt < best.rtt) best = { offset: (s.t1 - s.t0 + (s.t2 - s.t3)) / 2, rtt };
  }
  return best ? { ...best, samples: n } : null;
}
