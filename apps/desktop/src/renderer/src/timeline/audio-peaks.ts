/**
 * The editor's peaks of an audio file (decision 0037 §2.4, D18): fetch the bytes over `rr-audio:`,
 * decode them off-device (`OfflineAudioContext`: the editor never opens an output device) and
 * compute the peaks in slices between frames (`waveform.ts`), cached per file + mtime so a
 * re-render, a second panel or an undo of the file never decodes again; a changed mtime computes
 * again. The decoded channels are dropped as soon as the peaks exist. Plain data + functions.
 */
import { audioUrl } from '../../../shared/audio-files';
import {
  createPeaksJob,
  finishPeaks,
  peaksKey,
  stepPeaksJob,
  type WaveformPeaks,
} from './waveform';

export type DecodedAudio = { channels: Float32Array[]; sampleRate: number };

/** The browser side of a load (tests pass fakes). */
export type PeaksDeps = {
  fetchBytes(url: string): Promise<ArrayBuffer>;
  decode(bytes: ArrayBuffer): Promise<DecodedAudio>;
  /** Wait until the next frame's gap (between two slices). */
  idle(): Promise<void>;
};

/** Decoded at this rate when the browser has to resample (the length in seconds is kept). */
const DECODE_RATE = 44100;

export const browserPeaksDeps: PeaksDeps = {
  async fetchBytes(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.arrayBuffer();
  },
  async decode(bytes) {
    const ctx = new OfflineAudioContext(1, 1, DECODE_RATE);
    const buf = await ctx.decodeAudioData(bytes);
    return {
      channels: Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)),
      sampleRate: buf.sampleRate,
    };
  },
  idle: () => new Promise((r) => setTimeout(r, 0)),
};

/** The decode / fetch failure as one line (the row's tooltip). */
export const peaksFailure = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  return m && !/^EncodingError|decode/i.test(m) ? m : 'decode failed';
};

const MAX_CACHED = 6;
const cache = new Map<string, Promise<WaveformPeaks>>();

/** Forget every cached peaks (tests). */
export const clearPeaksCache = (): void => cache.clear();

/**
 * The peaks of `file` at `mtimeMs`; one load per key (a second call shares it). A failed load is
 * not cached, so a retry (the file replaced) tries again.
 */
export function loadPeaks(
  file: string,
  mtimeMs: number,
  deps: PeaksDeps = browserPeaksDeps,
): Promise<WaveformPeaks> {
  const key = peaksKey(file, mtimeMs);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key); // most recent last
    cache.set(key, hit);
    return hit;
  }
  const p = (async () => {
    const bytes = await deps.fetchBytes(audioUrl(file, mtimeMs));
    const audio = await deps.decode(bytes);
    const job = createPeaksJob(audio.channels, audio.sampleRate);
    while (!stepPeaksJob(job)) await deps.idle();
    return finishPeaks(job);
  })();
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
  return p;
}
