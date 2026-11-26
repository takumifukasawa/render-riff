/**
 * Per-lane GPU time: timestamp-query around the lane's compute pass when the device has the
 * `timestamp-query` feature, else CPU encode time (labelled `cpu`, not comparable to GPU ms).
 * Readback is throttled by the caller (one map in flight at a time).
 */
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
  /** Last measured milliseconds (null until the first sample). */
  ms: number | null = null;

  constructor(
    private readonly device: GPUDevice,
    label: string,
  ) {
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

  /** `timestampWrites` for the compute pass (undefined on the CPU fallback). */
  passWrites(): GPUComputePassTimestampWrites | undefined {
    this.cpuStart = performance.now();
    if (!this.querySet) return undefined;
    return { querySet: this.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
  }

  /** After the pass ended: resolve + copy when a readback is wanted and none is in flight. */
  afterPass(encoder: GPUCommandEncoder, wantSample: boolean): void {
    if (this.source === 'cpu') {
      if (wantSample) this.ms = performance.now() - this.cpuStart;
      return;
    }
    if (!wantSample || this.mapping || !this.querySet || !this.resolve || !this.read) return;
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
        if (ns >= 0 && ns < 1e10) this.ms = ns / 1e6;
        this.mapping = false;
      },
      () => {
        this.mapping = false;
      },
    );
  }

  dispose(): void {
    this.disposed = true;
    this.querySet?.destroy();
    this.resolve?.destroy();
    this.read?.destroy();
  }
}
