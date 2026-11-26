/**
 * Mean of the last `size` samples. GPU timestamp queries are quantised (Metal: ~0.065 ms), so one
 * frame's reading is 0 or a multiple of the step; averaging N frames' readings recovers sub-step
 * resolution because the true time jitters across step boundaries. `size` 1 = the raw
 * per-frame reading (debugging).
 */
export class RollingMean {
  private readonly buf: number[] = [];
  private next = 0;
  private sum = 0;
  /** Latest raw sample (null until the first). */
  last: number | null = null;

  constructor(readonly size = 16) {
    if (!Number.isInteger(size) || size < 1) throw new Error(`RollingMean size must be >= 1`);
  }

  /** Add a sample; returns the mean of the window (fewer than `size` samples until it fills). */
  push(v: number): number {
    this.last = v;
    if (this.buf.length < this.size) {
      this.buf.push(v);
      this.sum += v;
    } else {
      this.sum += v - this.buf[this.next]!;
      this.buf[this.next] = v;
      this.next = (this.next + 1) % this.size;
    }
    return this.sum / this.buf.length;
  }

  get count(): number {
    return this.buf.length;
  }
}
