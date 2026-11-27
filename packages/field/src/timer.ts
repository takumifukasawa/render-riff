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
export type PassTimers<K extends string> = {
  readonly source: TimingSource;
  readonly ms: Record<K, number | null>;
  readonly msRaw: Record<K, number | null>;
  readonly means: Record<K, RollingMean>;
  readonly intervalMs: number;
  readonly querySet: GPUQuerySet | null;
  readonly resolveBuf: GPUBuffer | null;
  readonly readBuf: GPUBuffer | null;
  readonly cpuStart: Partial<Record<K, number>>;
  readonly written: Set<K>;
  mapping: boolean;
  disposed: boolean;
  due: boolean;
  sample: boolean;
  last: number;
  readonly keys: readonly K[];
};

export function createPassTimers<K extends string>(
  device: GPUDevice,
  keys: readonly K[],
  label: string,
  options: { intervalMs?: number; window?: number } = {},
): PassTimers<K> {
  const window = options.window ?? 16;
  const source: TimingSource = device.features.has('timestamp-query') ? 'gpu' : 'cpu';
  let querySet: GPUQuerySet | null = null;
  let resolveBuf: GPUBuffer | null = null;
  let readBuf: GPUBuffer | null = null;
  if (source === 'gpu') {
    const n = keys.length * 2;
    querySet = device.createQuerySet({ label: `${label} ts`, type: 'timestamp', count: n });
    resolveBuf = device.createBuffer({
      label: `${label} ts resolve`,
      size: n * 8,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    readBuf = device.createBuffer({
      label: `${label} ts read`,
      size: n * 8,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }
  return {
    source,
    ms: Object.fromEntries(keys.map((k) => [k, null])) as Record<K, number | null>,
    msRaw: Object.fromEntries(keys.map((k) => [k, null])) as Record<K, number | null>,
    means: Object.fromEntries(keys.map((k) => [k, createRollingMean(window)])) as Record<
      K,
      RollingMean
    >,
    intervalMs: options.intervalMs ?? (window > 1 ? 0 : 250),
    querySet,
    resolveBuf,
    readBuf,
    cpuStart: {},
    written: new Set<K>(),
    mapping: false,
    disposed: false,
    due: false,
    sample: false,
    last: -Infinity,
    keys,
  };
}

/**
 * Call once per frame before the first pass. `preferred` = this frame carries the work worth
 * timing (the field: a frame with a splat); other frames are sampled only when no preferred one
 * came for 4 intervals, so the reading is not always the near-empty update-only frame.
 */
export function beginFramePassTimers<K extends string>(
  tm: PassTimers<K>,
  now: number,
  preferred = true,
): void {
  tm.written.clear();
  const age = now - tm.last;
  tm.sample =
    !tm.mapping && (preferred ? age >= tm.intervalMs : age >= Math.max(tm.intervalMs, 250) * 4);
  if (tm.sample) tm.last = now;
}

/**
 * `timestampWrites` for pass `k` (undefined on the CPU fallback or when not sampling). Several
 * passes can share one measurement: the first writes `'begin'`, the last `'end'` (default
 * `'both'` = a single pass); the pair then spans everything encoded in between.
 */
export function writesPassTimers<K extends string>(
  tm: PassTimers<K>,
  k: K,
  part: 'begin' | 'end' | 'both' = 'both',
): GPUComputePassTimestampWrites | undefined {
  if (part !== 'end') tm.cpuStart[k] = performance.now();
  if (!tm.querySet || !tm.sample) return undefined;
  const i = tm.keys.indexOf(k);
  tm.written.add(k);
  return {
    querySet: tm.querySet,
    ...(part !== 'end' ? { beginningOfPassWriteIndex: i * 2 } : {}),
    ...(part !== 'begin' ? { endOfPassWriteIndex: i * 2 + 1 } : {}),
  };
}

/** After pass `k` ended (CPU fallback: encode time). */
export function endPassTimers<K extends string>(tm: PassTimers<K>, k: K): void {
  if (tm.source === 'cpu' && tm.sample) {
    recordPassTimers(tm, k, performance.now() - (tm.cpuStart[k] ?? performance.now()));
  }
}

/** After every pass of the frame was encoded. */
export function endFramePassTimers<K extends string>(
  tm: PassTimers<K>,
  encoder: GPUCommandEncoder,
): void {
  if (!tm.sample || !tm.querySet || !tm.resolveBuf || !tm.readBuf) return;
  if (tm.written.size === 0) return;
  const n = tm.keys.length * 2;
  // Passes not encoded this frame keep their last value (their slots are skipped on read).
  encoder.resolveQuerySet(tm.querySet, 0, n, tm.resolveBuf, 0);
  encoder.copyBufferToBuffer(tm.resolveBuf, 0, tm.readBuf, 0, n * 8);
  tm.due = true;
}

export function afterSubmitPassTimers<K extends string>(tm: PassTimers<K>): void {
  if (tm.disposed || !tm.due || !tm.readBuf) return;
  tm.due = false;
  tm.mapping = true;
  const read = tm.readBuf;
  const done = new Set(tm.written);
  read.mapAsync(GPUMapMode.READ).then(
    () => {
      if (tm.disposed) return;
      const t = new BigInt64Array(read.getMappedRange().slice(0));
      read.unmap();
      tm.keys.forEach((k, i) => {
        if (!done.has(k)) return;
        const ns = Number(t[i * 2 + 1]! - t[i * 2]!);
        if (ns >= 0 && ns < 1e10) recordPassTimers(tm, k, ns / 1e6);
      });
      tm.mapping = false;
    },
    () => {
      tm.mapping = false;
    },
  );
}

function recordPassTimers<K extends string>(tm: PassTimers<K>, k: K, ms: number): void {
  tm.msRaw[k] = ms;
  tm.ms[k] = pushRollingMean(tm.means[k], ms);
}

export function disposePassTimers<K extends string>(tm: PassTimers<K>): void {
  tm.disposed = true;
  tm.querySet?.destroy();
  tm.resolveBuf?.destroy();
  tm.readBuf?.destroy();
}
