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
export type LaneTimer = {
  readonly source: TimingSource;
  querySet: GPUQuerySet | null;
  resolve: GPUBuffer | null;
  read: GPUBuffer | null;
  mapping: boolean;
  disposed: boolean;
  due: boolean;
  cpuStart: number;
  readonly mean: RollingMean;
  /** Milliseconds averaged over `window` readings (null until the first sample). */
  ms: number | null;
  /** Latest single reading, unaveraged (null until the first sample). */
  msRaw: number | null;
  readonly device: GPUDevice;
};

export function createLaneTimer(device: GPUDevice, label: string, window = 16): LaneTimer {
  const self: LaneTimer = {
    source: device.features.has('timestamp-query') ? 'gpu' : 'cpu',
    querySet: null,
    resolve: null,
    read: null,
    mapping: false,
    disposed: false,
    due: false,
    cpuStart: 0,
    mean: createRollingMean(window),
    ms: null,
    msRaw: null,
    device,
  };
  if (self.source === 'gpu') {
    self.querySet = device.createQuerySet({ label: `${label} ts`, type: 'timestamp', count: 2 });
    self.resolve = device.createBuffer({
      label: `${label} ts resolve`,
      size: 16,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    self.read = device.createBuffer({
      label: `${label} ts read`,
      size: 16,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }
  return self;
}

/**
 * `timestampWrites` for a compute pass (undefined on the CPU fallback, or for a middle pass).
 * One timer spans several passes (the fixed steps of a frame): `first` writes the begin stamp,
 * `last` the end stamp; both for a single pass.
 */
export function passWritesLaneTimer(
  self: LaneTimer,
  first = true,
  last = true,
): GPUComputePassTimestampWrites | undefined {
  if (first) self.cpuStart = performance.now();
  if (!self.querySet || (!first && !last)) return undefined;
  return {
    querySet: self.querySet,
    ...(first ? { beginningOfPassWriteIndex: 0 } : {}),
    ...(last ? { endOfPassWriteIndex: 1 } : {}),
  };
}

/** After the pass ended: resolve + copy when a readback is wanted and none is in flight. */
export function afterPassLaneTimer(
  self: LaneTimer,
  encoder: GPUCommandEncoder,
  wantSample: boolean,
): void {
  if (self.source === 'cpu') {
    if (wantSample) recordLaneTimer(self, performance.now() - self.cpuStart);
    return;
  }
  // Averaging reads back whenever no map is in flight; window 1 follows the caller's throttle.
  if (
    !(wantSample || self.mean.size > 1) ||
    self.mapping ||
    !self.querySet ||
    !self.resolve ||
    !self.read
  )
    return;
  encoder.resolveQuerySet(self.querySet, 0, 2, self.resolve, 0);
  encoder.copyBufferToBuffer(self.resolve, 0, self.read, 0, 16);
  self.due = true;
}

export function afterSubmitLaneTimer(self: LaneTimer): void {
  if (self.disposed || !self.due || !self.read) return;
  self.due = false;
  self.mapping = true;
  const read = self.read;
  read.mapAsync(GPUMapMode.READ).then(
    () => {
      if (self.disposed) return;
      const t = new BigInt64Array(read.getMappedRange().slice(0));
      read.unmap();
      const ns = Number(t[1]! - t[0]!);
      if (ns >= 0 && ns < 1e10) recordLaneTimer(self, ns / 1e6);
      self.mapping = false;
    },
    () => {
      self.mapping = false;
    },
  );
}

function recordLaneTimer(self: LaneTimer, ms: number): void {
  self.msRaw = ms;
  self.ms = pushRollingMean(self.mean, ms);
}

export function disposeLaneTimer(self: LaneTimer): void {
  self.disposed = true;
  self.querySet?.destroy();
  self.resolve?.destroy();
  self.read?.destroy();
}
