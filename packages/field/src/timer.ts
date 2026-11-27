/**
 * GPU ms per named pass (timestamp-query when the device has `timestamp-query`, else CPU encode
 * time, labelled `cpu`). One resolve + map in flight at a time; sampled at most every
 * `intervalMs` (the HUD reads `ms`). Metal quantises timestamps (~0.065 ms), so `ms[k]` is the mean
 * of the last `window` readings (default 16, `intervalMs` 0 = every eligible frame); `window: 1`
 * restores the raw sampled-every-`intervalMs` reading (debugging). `msRaw[k]` is the latest single
 * reading.
 */
import { RollingMean, createRollingMean, pushRollingMean } from '@render-riff/gpu-pass';

export type TimingSource = 'gpu' | 'cpu';

export class PassTimers<K extends string> {
  readonly source: TimingSource;
  readonly ms: Record<K, number | null>;
  readonly msRaw: Record<K, number | null>;
  private readonly means: Record<K, RollingMean>;
  private readonly intervalMs: number;
  private readonly querySet: GPUQuerySet | null = null;
  private readonly resolveBuf: GPUBuffer | null = null;
  private readonly readBuf: GPUBuffer | null = null;
  private readonly cpuStart: Partial<Record<K, number>> = {};
  private readonly written = new Set<K>();
  private mapping = false;
  private disposed = false;
  private due = false;
  private sample = false;
  private last = -Infinity;

  constructor(
    device: GPUDevice,
    private readonly keys: readonly K[],
    label: string,
    options: { intervalMs?: number; window?: number } = {},
  ) {
    const window = options.window ?? 16;
    this.intervalMs = options.intervalMs ?? (window > 1 ? 0 : 250);
    this.means = Object.fromEntries(keys.map((k) => [k, createRollingMean(window)])) as Record<
      K,
      RollingMean
    >;
    this.msRaw = Object.fromEntries(keys.map((k) => [k, null])) as Record<K, number | null>;
    this.source = device.features.has('timestamp-query') ? 'gpu' : 'cpu';
    this.ms = Object.fromEntries(keys.map((k) => [k, null])) as Record<K, number | null>;
    if (this.source === 'gpu') {
      const n = keys.length * 2;
      this.querySet = device.createQuerySet({ label: `${label} ts`, type: 'timestamp', count: n });
      this.resolveBuf = device.createBuffer({
        label: `${label} ts resolve`,
        size: n * 8,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      this.readBuf = device.createBuffer({
        label: `${label} ts read`,
        size: n * 8,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
    }
  }

  /**
   * Call once per frame before the first pass. `preferred` = this frame carries the work worth
   * timing (the field: a frame with a splat); other frames are sampled only when no preferred one
   * came for 4 intervals, so the reading is not always the near-empty update-only frame.
   */
  beginFrame(now: number, preferred = true): void {
    this.written.clear();
    const age = now - this.last;
    this.sample =
      !this.mapping &&
      (preferred ? age >= this.intervalMs : age >= Math.max(this.intervalMs, 250) * 4);
    if (this.sample) this.last = now;
  }

  /**
   * `timestampWrites` for pass `k` (undefined on the CPU fallback or when not sampling). Several
   * passes can share one measurement: the first writes `'begin'`, the last `'end'` (default
   * `'both'` = a single pass); the pair then spans everything encoded in between.
   */
  writes(k: K, part: 'begin' | 'end' | 'both' = 'both'): GPUComputePassTimestampWrites | undefined {
    if (part !== 'end') this.cpuStart[k] = performance.now();
    if (!this.querySet || !this.sample) return undefined;
    const i = this.keys.indexOf(k);
    this.written.add(k);
    return {
      querySet: this.querySet,
      ...(part !== 'end' ? { beginningOfPassWriteIndex: i * 2 } : {}),
      ...(part !== 'begin' ? { endOfPassWriteIndex: i * 2 + 1 } : {}),
    };
  }

  /** After pass `k` ended (CPU fallback: encode time). */
  end(k: K): void {
    if (this.source === 'cpu' && this.sample) {
      this.record(k, performance.now() - (this.cpuStart[k] ?? performance.now()));
    }
  }

  /** After every pass of the frame was encoded. */
  endFrame(encoder: GPUCommandEncoder): void {
    if (!this.sample || !this.querySet || !this.resolveBuf || !this.readBuf) return;
    if (this.written.size === 0) return;
    const n = this.keys.length * 2;
    // Passes not encoded this frame keep their last value (their slots are skipped on read).
    encoder.resolveQuerySet(this.querySet, 0, n, this.resolveBuf, 0);
    encoder.copyBufferToBuffer(this.resolveBuf, 0, this.readBuf, 0, n * 8);
    this.due = true;
  }

  afterSubmit(): void {
    if (this.disposed || !this.due || !this.readBuf) return;
    this.due = false;
    this.mapping = true;
    const read = this.readBuf;
    const done = new Set(this.written);
    read.mapAsync(GPUMapMode.READ).then(
      () => {
        if (this.disposed) return;
        const t = new BigInt64Array(read.getMappedRange().slice(0));
        read.unmap();
        this.keys.forEach((k, i) => {
          if (!done.has(k)) return;
          const ns = Number(t[i * 2 + 1]! - t[i * 2]!);
          if (ns >= 0 && ns < 1e10) this.record(k, ns / 1e6);
        });
        this.mapping = false;
      },
      () => {
        this.mapping = false;
      },
    );
  }

  private record(k: K, ms: number): void {
    this.msRaw[k] = ms;
    this.ms[k] = pushRollingMean(this.means[k], ms);
  }

  dispose(): void {
    this.disposed = true;
    this.querySet?.destroy();
    this.resolveBuf?.destroy();
    this.readBuf?.destroy();
  }
}
