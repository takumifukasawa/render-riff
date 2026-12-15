/**
 * Audio waveform peaks (decision 0037 §2.4, §9; CA0 seam, F2 slice C). Pure: peaks are computed from
 * a decoded `Float32Array` (mono min / max per `PEAK_SAMPLES` samples plus a coarse level per
 * `PEAK_SAMPLES_COARSE`) in slices between frames, and drawn as a min / max envelope over the
 * audio's span on the Audio row (a pinned row, `pinned-rows.ts`). CA0 defines the data shape only.
 */

/** Samples per fine peak. */
export const PEAK_SAMPLES = 256;
/** Samples per coarse peak (zoomed out). */
export const PEAK_SAMPLES_COARSE = 4096;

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
