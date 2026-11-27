/**
 * Per-lane GPU time: timestamp-query around the lane's compute pass when the device has the
 * `timestamp-query` feature, else CPU encode time (labelled `cpu`, not comparable to GPU ms).
 * One map in flight at a time. Metal quantises timestamps (~0.065 ms), so `ms` is the mean of the
 * last `window` readings (default 16, sampled as often as the map allows); `window: 1` keeps the
 * raw per-frame reading, throttled by the caller's `wantSample` (debugging path). `msRaw` is
 * always the latest single reading.
 */
import { RollingMean, createRollingMean, pushRollingMean } from '@render-riff/gpu-pass';

export type TimingSource = 'gpu' | 'cpu';

export class LaneTimer {
  readonly source: TimingSource;
  private readonly querySet: GPUQuerySet | null = null;
  private readonly resolve: GPUBuffer | null = null;
  private readonly read: GPUBuffer | null = null;
  private mapping = false;
  private disposed = false;
  private due = false;
  private cpuStart = 0;
  private readonly mean: RollingMean;
  /** Milliseconds averaged over `window` readings (null until the first sample). */
  ms: number | null = null;
  /** Latest single reading, unaveraged (null until the first sample). */
  msRaw: number | null = null;

  constructor(
    private readonly device: GPUDevice,
    label: string,
    window = 16,
  ) {
    this.mean = createRollingMean(window);
    this.source = device.features.has('timestamp-query') ? 'gpu' : 'cpu';
    if (this.source === 'gpu') {
      this.querySet = device.createQuerySet({ label: `${label} ts`, type: 'timestamp', count: 2 });
      this.resolve = device.createBuffer({
        label: `${label} ts resolve`,
        size: 16,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      this.read = device.createBuffer({
        label: `${label} ts read`,
        size: 16,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
    }
  }

  /**
   * `timestampWrites` for a compute pass (undefined on the CPU fallback, or for a middle pass).
   * One timer spans several passes (the fixed steps of a frame): `first` writes the begin stamp,
   * `last` the end stamp; both for a single pass.
   */
  passWrites(first = true, last = true): GPUComputePassTimestampWrites | undefined {
    if (first) this.cpuStart = performance.now();
    if (!this.querySet || (!first && !last)) return undefined;
    return {
      querySet: this.querySet,
      ...(first ? { beginningOfPassWriteIndex: 0 } : {}),
      ...(last ? { endOfPassWriteIndex: 1 } : {}),
    };
  }

  /** After the pass ended: resolve + copy when a readback is wanted and none is in flight. */
  afterPass(encoder: GPUCommandEncoder, wantSample: boolean): void {
    if (this.source === 'cpu') {
      if (wantSample) this.record(performance.now() - this.cpuStart);
      return;
    }
    // Averaging reads back whenever no map is in flight; window 1 follows the caller's throttle.
    if (
      !(wantSample || this.mean.size > 1) ||
      this.mapping ||
      !this.querySet ||
      !this.resolve ||
      !this.read
    )
      return;
    encoder.resolveQuerySet(this.querySet, 0, 2, this.resolve, 0);
    encoder.copyBufferToBuffer(this.resolve, 0, this.read, 0, 16);
    this.due = true;
  }

  afterSubmit(): void {
    if (this.disposed || !this.due || !this.read) return;
    this.due = false;
    this.mapping = true;
    const read = this.read;
    read.mapAsync(GPUMapMode.READ).then(
      () => {
        if (this.disposed) return;
        const t = new BigInt64Array(read.getMappedRange().slice(0));
        read.unmap();
        const ns = Number(t[1]! - t[0]!);
        if (ns >= 0 && ns < 1e10) this.record(ns / 1e6);
        this.mapping = false;
      },
      () => {
        this.mapping = false;
      },
    );
  }

  private record(ms: number): void {
    this.msRaw = ms;
    this.ms = pushRollingMean(this.mean, ms);
  }

  dispose(): void {
    this.disposed = true;
    this.querySet?.destroy();
    this.resolve?.destroy();
    this.read?.destroy();
  }
}
