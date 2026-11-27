/**
 * Mean of the last `size` samples. GPU timestamp queries are quantised (Metal: ~0.065 ms), so one
 * frame's reading is 0 or a multiple of the step; averaging N frames' readings recovers sub-step
 * resolution because the true time jitters across step boundaries. `size` 1 = the raw
 * per-frame reading (debugging).
 */
export type RollingMean = {
  readonly size: number;
  readonly buf: number[];
  next: number;
  sum: number;
  /** Latest raw sample (null until the first). */
  last: number | null;
};

export function createRollingMean(size = 16): RollingMean {
  if (!Number.isInteger(size) || size < 1) throw new Error(`RollingMean size must be >= 1`);
  return { size, buf: [], next: 0, sum: 0, last: null };
}

/** Add a sample; returns the mean of the window (fewer than `size` samples until it fills). */
export function pushRollingMean(m: RollingMean, v: number): number {
  m.last = v;
  if (m.buf.length < m.size) {
    m.buf.push(v);
    m.sum += v;
  } else {
    m.sum += v - m.buf[m.next]!;
    m.buf[m.next] = v;
    m.next = (m.next + 1) % m.size;
  }
  return m.sum / m.buf.length;
}

export function rollingMeanCount(m: RollingMean): number {
  return m.buf.length;
}
