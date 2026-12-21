/**
 * Per-pass GPU timers and the frame span (decision 0011 #24).
 *
 * Per-pass: the graph writes a timestamp marker (a compute pass with `timestampWrites` and one
 * no-op 1-workgroup dispatch) at the start of each view and after each pass, so ANY pass is timed (also wrapped stage-3
 * passes that open their own render passes without timestamp writes). Pass time = the marker
 * interval. The dispatch is required: Dawn on Metal writes no timestamp for a compute pass with
 * no dispatch, so empty markers resolved to 0 and every pass read 0.00 ms (P02). These are for display only: on Apple (TBDR) the per-pass sum over-counts the frame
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
type Stat = {
  readonly mean: RollingMean;
  ms: number | null;
};

function createStat(window: number): Stat {
  const stat: Stat = {
    mean: createRollingMean(window),
    ms: null,
  };
  return stat;
}

function pushStat(stat: Stat, v: number): void {
  stat.ms = pushRollingMean(stat.mean, v);
}
export type PassTimers = {
  readonly source: TimingSource;
  capacity: number;
  querySet: GPUQuerySet | null;
  /** No-op compute pipeline the markers dispatch (created once per timers / device). */
  markerPipeline: GPUComputePipeline | null;
  resolveBuf: GPUBuffer | null;
  readBuf: GPUBuffer | null;
  labels: (string | null)[];
  active: boolean;
  due: (string | null)[] | null;
  mapping: boolean;
  disposed: boolean;
  readonly gpu: Map<string, Stat>;
  readonly cpu: Map<string, Stat>;
  readonly device: GPUDevice;
  readonly window: number;
};

export function createPassTimers(device: GPUDevice, window = 16, initialCapacity = 32): PassTimers {
  const t: PassTimers = {
    source: device.features.has('timestamp-query') ? 'gpu' : 'none',
    capacity: initialCapacity,
    querySet: null,
    markerPipeline: null,
    resolveBuf: null,
    readBuf: null,
    labels: [],
    active: false,
    due: null,
    mapping: false,
    disposed: false,
    gpu: new Map<string, Stat>(),
    cpu: new Map<string, Stat>(),
    device,
    window,
  };
  return t;
}

const MARKER_WGSL = '@compute @workgroup_size(1) fn main() {}';

function ensureQuerySet(t: PassTimers): void {
  t.markerPipeline ??= t.device.createComputePipeline({
    label: 'render-graph marker',
    layout: 'auto',
    compute: {
      module: t.device.createShaderModule({ label: 'render-graph marker', code: MARKER_WGSL }),
      entryPoint: 'main',
    },
  });
  if (t.querySet) return;
  t.querySet = t.device.createQuerySet({
    label: 'render-graph ts',
    type: 'timestamp',
    count: t.capacity,
  });
  t.resolveBuf = t.device.createBuffer({
    label: 'render-graph ts resolve',
    size: t.capacity * 8,
    usage: BUF_QUERY_RESOLVE | BUF_COPY_SRC,
  });
  t.readBuf = t.device.createBuffer({
    label: 'render-graph ts read',
    size: t.capacity * 8,
    usage: BUF_MAP_READ | BUF_COPY_DST,
  });
}

/**
 * Start a frame. `markers` = how many markers this frame needs (views + passes); the query set
 * grows when it is too small (only while no map is in flight).
 */
export function beginTimersFrame(t: PassTimers, markers: number): void {
  t.labels = [];
  t.active = t.source === 'gpu' && !t.mapping && !t.disposed && markers > 0;
  if (!t.active) return;
  if (markers > t.capacity) {
    releaseTimerGpu(t);
    while (t.capacity < markers) t.capacity *= 2;
  }
  ensureQuerySet(t);
}

/** Writes a marker; `label` names the interval that ends here (null = start of a view). */
export function markTimer(t: PassTimers, encoder: GPUCommandEncoder, label: string | null): void {
  if (!t.active || !t.querySet || !t.markerPipeline || t.labels.length >= t.capacity) return;
  const pass = encoder.beginComputePass({
    label: 'render-graph marker',
    timestampWrites: { querySet: t.querySet, beginningOfPassWriteIndex: t.labels.length },
  });
  pass.setPipeline(t.markerPipeline);
  pass.dispatchWorkgroups(1);
  pass.end();
  t.labels.push(label);
}

/**
 * E2EFIX: times one compute node as `label` with timestamps on its own compute passes (begin of the
 * first, end of the last) instead of marker dispatches around it. F3-1 first put marker passes
 * next to the compute nodes; on Apple GPUs that scrambled every later stamp of the frame (negative
 * and lumped intervals, the cost of `game/sdf-objects` read on another pass). A pass that brings its
 * own `timestampWrites` is left alone; a node whose first pass does gets no GPU time.
 */
export function timedComputeEncoder(
  t: PassTimers,
  encoder: GPUCommandEncoder,
  label: string,
): GPUCommandEncoder {
  if (!t.active || !t.querySet) return encoder;
  let end = -1;
  let skip = false;
  const beginComputePass = (d: GPUComputePassDescriptor = {}) => {
    if (skip || d.timestampWrites) {
      if (end < 0) skip = true;
      return encoder.beginComputePass(d);
    }
    if (end < 0) {
      if (t.labels.length + 2 > t.capacity) {
        skip = true;
        return encoder.beginComputePass(d);
      }
      const begin = t.labels.length;
      end = begin + 1;
      t.labels.push(null, label);
      return encoder.beginComputePass({
        ...d,
        timestampWrites: {
          querySet: t.querySet!,
          beginningOfPassWriteIndex: begin,
          endOfPassWriteIndex: end,
        },
      });
    }
    return encoder.beginComputePass({
      ...d,
      timestampWrites: { querySet: t.querySet!, endOfPassWriteIndex: end },
    });
  };
  return new Proxy(encoder, {
    get(target, key) {
      if (key === 'beginComputePass') return beginComputePass;
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

export function recordTimerCpu(t: PassTimers, label: string, ms: number): void {
  let s = t.cpu.get(label);
  if (!s) t.cpu.set(label, (s = createStat(t.window)));
  pushStat(s!, ms);
}

/** After the last encode of the frame: resolve the markers into the read buffer. */
export function endTimersFrame(t: PassTimers, encoder: GPUCommandEncoder): void {
  if (!t.active || t.labels.length < 2 || !t.querySet) return;
  const n = t.labels.length;
  encoder.resolveQuerySet(t.querySet, 0, n, t.resolveBuf!, 0);
  encoder.copyBufferToBuffer(t.resolveBuf!, 0, t.readBuf!, 0, n * 8);
  t.due = t.labels;
  t.active = false;
}

export function afterSubmitTimers(t: PassTimers): void {
  const labels = t.due;
  const read = t.readBuf;
  if (t.disposed || !labels || !read) return;
  t.due = null;
  t.mapping = true;
  read.mapAsync(MAP_READ, 0, labels.length * 8).then(
    () => {
      if (t.disposed) return;
      const stamps = new BigInt64Array(read.getMappedRange(0, labels.length * 8).slice(0));
      read.unmap();
      t.mapping = false;
      for (const [label, ms] of markerDurations(stamps, labels)) {
        let s = t.gpu.get(label);
        if (!s) t.gpu.set(label, (s = createStat(t.window)));
        pushStat(s!, ms);
      }
    },
    () => {
      t.mapping = false;
    },
  );
}

/** Timings by label (`<view>/<pass>`). */
export function passTimerStats(t: PassTimers): Record<string, PassTiming> {
  const out: Record<string, PassTiming> = {};
  for (const k of new Set([...t.gpu.keys(), ...t.cpu.keys()])) {
    const g = t.gpu.get(k);
    out[k] = {
      gpuMs: g?.ms ?? null,
      gpuMsRaw: g?.mean.last ?? null,
      cpuMs: t.cpu.get(k)?.ms ?? null,
    };
  }
  return out;
}

function releaseTimerGpu(t: PassTimers): void {
  t.querySet?.destroy();
  t.resolveBuf?.destroy();
  t.readBuf?.destroy();
  t.querySet = t.resolveBuf = t.readBuf = null;
}

export function disposePassTimers(t: PassTimers): void {
  t.disposed = true;
  releaseTimerGpu(t);
  t.markerPipeline = null;
}

/**
 * Frame span = `queue.submit` -> `onSubmittedWorkDone` (wall clock, ms). The budget number of the
 * game view (decision 0011 #24). Call `track(queue)` right after the frame's submit. At most
 * `maxInFlight` spans are pending; extra frames are not sampled (keeps promises from piling up
 * when the GPU falls behind).
 */
export type FrameSpan = {
  readonly mean: RollingMean;
  inFlight: number;
  ms: number | null;
  msRaw: number | null;
  readonly now: () => number;
  readonly maxInFlight: number;
};

export function createFrameSpan(
  window = 16,
  now: () => number = () => performance.now(),
  maxInFlight = 3,
): FrameSpan {
  const span: FrameSpan = {
    mean: createRollingMean(window),
    inFlight: 0,
    ms: null,
    msRaw: null,
    now,
    maxInFlight,
  };
  return span;
}

export function trackFrameSpan(
  span: FrameSpan,
  queue: Pick<GPUQueue, 'onSubmittedWorkDone'>,
): void {
  if (span.inFlight >= span.maxInFlight) return;
  span.inFlight++;
  const t0 = span.now();
  queue.onSubmittedWorkDone().then(
    () => {
      span.inFlight--;
      const ms = span.now() - t0;
      span.msRaw = ms;
      span.ms = pushRollingMean(span.mean, ms);
    },
    () => {
      span.inFlight--;
    },
  );
}

export function frameSpanPending(span: FrameSpan): number {
  return span.inFlight;
}
