/**
 * Per-pass GPU timers and the frame span (decision 0011 #24).
 *
 * Per-pass: the graph writes a timestamp marker (an empty compute pass with `timestampWrites`)
 * at the start of each view and after each pass, so ANY pass is timed (also wrapped stage-3
 * passes that open their own render passes without timestamp writes). Pass time = the marker
 * interval. These are for display only: on Apple (TBDR) the per-pass sum over-counts the frame
 * 9-10x (S402), so the budget number is the frame span, never the sum.
 *
 * Frame span: `queue.submit` -> `onSubmittedWorkDone` resolve, wall clock.
 *
 * Both are averaged over the last `window` readings with gpu-pass `RollingMean` (Metal timestamps
 * are quantised to ~0.065 ms; same scheme as the T320 lane / field timers). One timestamp map in
 * flight at a time: frames recorded while it is mapped are not timed.
 */
import { RollingMean, createRollingMean, pushRollingMean } from '@render-riff/gpu-pass';

/** WebGPU spec values (no globals at module scope: this file is imported in Node tests). */
const BUF_MAP_READ = 0x0001;
const BUF_COPY_SRC = 0x0004;
const BUF_COPY_DST = 0x0008;
const BUF_QUERY_RESOLVE = 0x0200;
const MAP_READ = 0x0001;

export type TimingSource = 'gpu' | 'none';

export interface PassTiming {
  /** GPU ms averaged over the window (null: no timestamp-query, or no sample yet). */
  gpuMs: number | null;
  /** Latest single GPU reading. */
  gpuMsRaw: number | null;
  /** CPU encode ms averaged over the window (always available; not comparable to GPU ms). */
  cpuMs: number | null;
}

/**
 * Durations between consecutive markers. `labels[k]` names the interval (k-1, k); `labels[0]` and
 * `null` labels are not reported. Negative or absurd (>= 10 s) intervals are dropped (timestamp
 * resets on some drivers).
 */
export function markerDurations(
  stamps: ArrayLike<bigint>,
  labels: readonly (string | null)[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (let k = 1; k < labels.length && k < stamps.length; k++) {
    const label = labels[k];
    if (label == null) continue;
    const ns = Number(stamps[k]! - stamps[k - 1]!);
    if (!(ns >= 0 && ns < 1e10)) continue;
    out.set(label, (out.get(label) ?? 0) + ns / 1e6);
  }
  return out;
}

class Stat {
  readonly mean: RollingMean;
  ms: number | null = null;
  constructor(window: number) {
    this.mean = createRollingMean(window);
  }
  push(v: number): void {
    this.ms = pushRollingMean(this.mean, v);
  }
}

export class PassTimers {
  readonly source: TimingSource;
  private capacity: number;
  private querySet: GPUQuerySet | null = null;
  private resolveBuf: GPUBuffer | null = null;
  private readBuf: GPUBuffer | null = null;
  private labels: (string | null)[] = [];
  private active = false;
  private due: (string | null)[] | null = null;
  private mapping = false;
  private disposed = false;
  private readonly gpu = new Map<string, Stat>();
  private readonly cpu = new Map<string, Stat>();

  constructor(
    private readonly device: GPUDevice,
    private readonly window = 16,
    initialCapacity = 32,
  ) {
    this.source = device.features.has('timestamp-query') ? 'gpu' : 'none';
    this.capacity = initialCapacity;
  }

  private ensure(): void {
    if (this.querySet) return;
    this.querySet = this.device.createQuerySet({
      label: 'render-graph ts',
      type: 'timestamp',
      count: this.capacity,
    });
    this.resolveBuf = this.device.createBuffer({
      label: 'render-graph ts resolve',
      size: this.capacity * 8,
      usage: BUF_QUERY_RESOLVE | BUF_COPY_SRC,
    });
    this.readBuf = this.device.createBuffer({
      label: 'render-graph ts read',
      size: this.capacity * 8,
      usage: BUF_MAP_READ | BUF_COPY_DST,
    });
  }

  /**
   * Start a frame. `markers` = how many markers this frame needs (views + passes); the query set
   * grows when it is too small (only while no map is in flight).
   */
  beginFrame(markers: number): void {
    this.labels = [];
    this.active = this.source === 'gpu' && !this.mapping && !this.disposed && markers > 0;
    if (!this.active) return;
    if (markers > this.capacity) {
      this.releaseGpu();
      while (this.capacity < markers) this.capacity *= 2;
    }
    this.ensure();
  }

  /** Writes a marker; `label` names the interval that ends here (null = start of a view). */
  mark(encoder: GPUCommandEncoder, label: string | null): void {
    if (!this.active || !this.querySet || this.labels.length >= this.capacity) return;
    encoder
      .beginComputePass({
        label: 'render-graph marker',
        timestampWrites: { querySet: this.querySet, beginningOfPassWriteIndex: this.labels.length },
      })
      .end();
    this.labels.push(label);
  }

  recordCpu(label: string, ms: number): void {
    let s = this.cpu.get(label);
    if (!s) this.cpu.set(label, (s = new Stat(this.window)));
    s.push(ms);
  }

  /** After the last encode of the frame: resolve the markers into the read buffer. */
  endFrame(encoder: GPUCommandEncoder): void {
    if (!this.active || this.labels.length < 2 || !this.querySet) return;
    const n = this.labels.length;
    encoder.resolveQuerySet(this.querySet, 0, n, this.resolveBuf!, 0);
    encoder.copyBufferToBuffer(this.resolveBuf!, 0, this.readBuf!, 0, n * 8);
    this.due = this.labels;
    this.active = false;
  }

  afterSubmit(): void {
    const labels = this.due;
    const read = this.readBuf;
    if (this.disposed || !labels || !read) return;
    this.due = null;
    this.mapping = true;
    read.mapAsync(MAP_READ, 0, labels.length * 8).then(
      () => {
        if (this.disposed) return;
        const stamps = new BigInt64Array(read.getMappedRange(0, labels.length * 8).slice(0));
        read.unmap();
        this.mapping = false;
        for (const [label, ms] of markerDurations(stamps, labels)) {
          let s = this.gpu.get(label);
          if (!s) this.gpu.set(label, (s = new Stat(this.window)));
          s.push(ms);
        }
      },
      () => {
        this.mapping = false;
      },
    );
  }

  /** Timings by label (`<view>/<pass>`). */
  stats(): Record<string, PassTiming> {
    const out: Record<string, PassTiming> = {};
    for (const k of new Set([...this.gpu.keys(), ...this.cpu.keys()])) {
      const g = this.gpu.get(k);
      out[k] = {
        gpuMs: g?.ms ?? null,
        gpuMsRaw: g?.mean.last ?? null,
        cpuMs: this.cpu.get(k)?.ms ?? null,
      };
    }
    return out;
  }

  private releaseGpu(): void {
    this.querySet?.destroy();
    this.resolveBuf?.destroy();
    this.readBuf?.destroy();
    this.querySet = this.resolveBuf = this.readBuf = null;
  }

  dispose(): void {
    this.disposed = true;
    this.releaseGpu();
  }
}

/**
 * Frame span = `queue.submit` -> `onSubmittedWorkDone` (wall clock, ms). The budget number of the
 * game view (decision 0011 #24). Call `track(queue)` right after the frame's submit. At most
 * `maxInFlight` spans are pending; extra frames are not sampled (keeps promises from piling up
 * when the GPU falls behind).
 */
export class FrameSpan {
  private readonly mean: RollingMean;
  private inFlight = 0;
  ms: number | null = null;
  msRaw: number | null = null;

  constructor(
    window = 16,
    private readonly now: () => number = () => performance.now(),
    private readonly maxInFlight = 3,
  ) {
    this.mean = createRollingMean(window);
  }

  track(queue: Pick<GPUQueue, 'onSubmittedWorkDone'>): void {
    if (this.inFlight >= this.maxInFlight) return;
    this.inFlight++;
    const t0 = this.now();
    queue.onSubmittedWorkDone().then(
      () => {
        this.inFlight--;
        const ms = this.now() - t0;
        this.msRaw = ms;
        this.ms = pushRollingMean(this.mean, ms);
      },
      () => {
        this.inFlight--;
      },
    );
  }

  get pending(): number {
    return this.inFlight;
  }
}
