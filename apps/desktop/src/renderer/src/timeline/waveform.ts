/**
 * Audio waveform peaks (decision 0037 §2.4, §9; CA0 seam, CA5). Pure: peaks are computed from the
 * decoded channels (`Float32Array`s) as a mono min / max envelope, one fine level per `PEAK_SAMPLES`
 * samples and a coarse one per `PEAK_SAMPLES_COARSE`. A job runs in slices (`stepPeaksJob`, a time
 * budget per call, <= `PEAK_SLICE_MS` between frames) so a 5 minute file never blocks a frame, and
 * the lane draws the envelope over the audio's span (`drawWaveform`, one 1 px bar per pixel column).
 * The cache is per file + mtime (`peaksKey`). Plain data + functions.
 */
import { tickToX, xToTick, type Viewport } from './view-model-time';

/** Samples per fine peak. */
export const PEAK_SAMPLES = 256;
/** Samples per coarse peak (zoomed out). */
export const PEAK_SAMPLES_COARSE = 4096;
/** Time budget (ms) of one slice of a peaks job (0037 §9). */
export const PEAK_SLICE_MS = 4;

/** One level of peaks: `min[i]` / `max[i]` cover samples `[i * samplesPerPeak, (i + 1) * samplesPerPeak)`. */
export type PeakLevel = {
  readonly samplesPerPeak: number;
  readonly min: Float32Array;
  readonly max: Float32Array;
};

/** The peaks of one decoded file (fine and coarse level). */
export type WaveformPeaks = {
  readonly sampleRate: number;
  /** Length of the decoded audio in samples. */
  readonly length: number;
  readonly fine: PeakLevel;
  readonly coarse: PeakLevel;
};

/** The cache key of a file's peaks: a changed file (mtime) is computed again. */
export const peaksKey = (file: string, mtimeMs: number): string =>
  `${file}\n${Math.floor(mtimeMs)}`;

/** The length of the audio in seconds. */
export const peaksSeconds = (p: WaveformPeaks): number =>
  p.sampleRate > 0 ? p.length / p.sampleRate : 0;

// ---- computing --------------------------------------------------------------------------------

/** A peaks computation in progress: `stepPeaksJob` until it answers true, then `finishPeaks`. */
export type PeaksJob = {
  readonly channels: readonly Float32Array[];
  readonly sampleRate: number;
  readonly length: number;
  readonly min: Float32Array;
  readonly max: Float32Array;
  /** The next fine peak to compute. */
  next: number;
};

export function createPeaksJob(channels: readonly Float32Array[], sampleRate: number): PeaksJob {
  const length = channels.reduce((n, c) => Math.max(n, c.length), 0);
  const count = Math.ceil(length / PEAK_SAMPLES);
  return {
    channels,
    sampleRate,
    length,
    min: new Float32Array(count),
    max: new Float32Array(count),
    next: 0,
  };
}

/** Fine peaks computed per time check (a `performance.now` call costs more than a few peaks). */
const PEAKS_PER_CHECK = 64;

/**
 * Compute peaks for about `budgetMs`; true when the job is done. `now` is injectable for tests.
 * No allocation.
 */
export function stepPeaksJob(
  job: PeaksJob,
  budgetMs: number = PEAK_SLICE_MS,
  now: () => number = () => performance.now(),
): boolean {
  const total = job.min.length;
  const start = now();
  while (job.next < total) {
    const stop = Math.min(total, job.next + PEAKS_PER_CHECK);
    for (let p = job.next; p < stop; p++) {
      const from = p * PEAK_SAMPLES;
      let lo = Infinity;
      let hi = -Infinity;
      for (let c = 0; c < job.channels.length; c++) {
        const ch = job.channels[c]!;
        const to = Math.min(from + PEAK_SAMPLES, ch.length);
        for (let i = from; i < to; i++) {
          const v = ch[i]!;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      job.min[p] = lo === Infinity ? 0 : lo;
      job.max[p] = hi === -Infinity ? 0 : hi;
    }
    job.next = stop;
    if (job.next < total && now() - start >= budgetMs) return false;
  }
  return true;
}

/** The coarse level from the fine one (each coarse peak = the min / max of its fine peaks). */
function coarseLevel(fine: PeakLevel): PeakLevel {
  const ratio = PEAK_SAMPLES_COARSE / PEAK_SAMPLES;
  const count = Math.ceil(fine.min.length / ratio);
  const min = new Float32Array(count);
  const max = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let lo = Infinity;
    let hi = -Infinity;
    const end = Math.min(fine.min.length, (i + 1) * ratio);
    for (let j = i * ratio; j < end; j++) {
      if (fine.min[j]! < lo) lo = fine.min[j]!;
      if (fine.max[j]! > hi) hi = fine.max[j]!;
    }
    min[i] = lo === Infinity ? 0 : lo;
    max[i] = hi === -Infinity ? 0 : hi;
  }
  return { samplesPerPeak: PEAK_SAMPLES_COARSE, min, max };
}

/** The peaks of a finished job. */
export function finishPeaks(job: PeaksJob): WaveformPeaks {
  const fine: PeakLevel = { samplesPerPeak: PEAK_SAMPLES, min: job.min, max: job.max };
  return { sampleRate: job.sampleRate, length: job.length, fine, coarse: coarseLevel(fine) };
}

/** All peaks at once (tests, the bench; the editor uses the sliced job). */
export function computePeaks(channels: readonly Float32Array[], sampleRate: number): WaveformPeaks {
  const job = createPeaksJob(channels, sampleRate);
  stepPeaksJob(job, Infinity);
  return finishPeaks(job);
}

// ---- drawing ----------------------------------------------------------------------------------

/** What `drawWaveform` needs of the row. */
export type WaveformView = {
  viewport: Viewport;
  /** Ticks per second of the timeline. */
  tickResolution: number;
  /** The timeline tick where the audio's second 0 plays (0037 §1). */
  offset: number;
  /** Lane size in CSS px. */
  w: number;
  h: number;
  /** Envelope colour. */
  color: string;
};

/** The level whose peaks are at least about a pixel wide: fine when zoomed in, coarse otherwise. */
export function levelFor(p: WaveformPeaks, samplesPerPx: number): PeakLevel {
  return samplesPerPx >= PEAK_SAMPLES * 2 ? p.coarse : p.fine;
}

/** The audio's end tick on the timeline (offset + its length). */
export const audioEndTick = (p: WaveformPeaks, offset: number, tickResolution: number): number =>
  offset + peaksSeconds(p) * tickResolution;

/**
 * The envelope over the audio's span: per pixel column the min / max of the peaks under it (a
 * 1 px bar around the centre line; at least 1 px high so silence stays visible). Draws nothing for
 * an empty file. At most `w` columns, each reading `samplesPerPx / samplesPerPeak` peaks.
 */
export function drawWaveform(
  ctx: CanvasRenderingContext2D,
  p: WaveformPeaks,
  v: WaveformView,
): void {
  if (p.length <= 0 || p.sampleRate <= 0 || v.tickResolution <= 0) return;
  const ticksPerSample = v.tickResolution / p.sampleRate;
  const samplesPerPx = 1 / (v.viewport.pxPerTick * ticksPerSample);
  const level = levelFor(p, samplesPerPx);
  const peaks = level.min.length;
  const x0 = Math.max(0, Math.floor(tickToX(v.viewport, v.offset)));
  const x1 = Math.min(
    v.w,
    Math.ceil(tickToX(v.viewport, audioEndTick(p, v.offset, v.tickResolution))),
  );
  const mid = v.h / 2;
  const amp = Math.max(1, mid - 1);
  ctx.fillStyle = v.color;
  for (let x = x0; x < x1; x++) {
    const s0 = (xToTick(v.viewport, x) - v.offset) / ticksPerSample;
    const s1 = (xToTick(v.viewport, x + 1) - v.offset) / ticksPerSample;
    let i0 = Math.floor(s0 / level.samplesPerPeak);
    let i1 = Math.ceil(s1 / level.samplesPerPeak);
    if (i0 < 0) i0 = 0;
    if (i1 > peaks) i1 = peaks;
    if (i1 <= i0) {
      if (i0 >= peaks) continue;
      i1 = i0 + 1;
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = i0; i < i1; i++) {
      if (level.min[i]! < lo) lo = level.min[i]!;
      if (level.max[i]! > hi) hi = level.max[i]!;
    }
    const yTop = mid - Math.min(1, hi) * amp;
    const yBot = mid - Math.max(-1, lo) * amp;
    ctx.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
  }
}
