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

/** The output's limit (`MAX_AUDIO_SECONDS` in host/engine-service/timeline-audio.ts; a test pins them equal). */
export const MAX_PEAKS_SECONDS = 20 * 60;

const tooLong = (seconds: number): Error =>
  new Error(
    `longer than ${MAX_PEAKS_SECONDS / 60} min (${Math.round(seconds / 60)} min; longer sets need streaming)`,
  );

/**
 * The length of a RIFF/WAVE file from its header (data size / byte rate), or null for any other
 * container. Read before the browser allocates the decoded samples (F6: a long PCM file is
 * hundreds of MB decoded).
 */
export function wavSeconds(bytes: ArrayBuffer): number | null {
  if (bytes.byteLength < 12) return null;
  const v = new DataView(bytes);
  const tag = (o: number) =>
    String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let byteRate = 0;
  for (let o = 12; o + 8 <= bytes.byteLength;) {
    const size = v.getUint32(o + 4, true);
    if (tag(o) === 'fmt ' && o + 20 <= bytes.byteLength) byteRate = v.getUint32(o + 16, true);
    if (tag(o) === 'data') {
      // a streamed file may carry 0 / 0xFFFFFFFF: take what the buffer holds
      const n = size === 0 || size === 0xffffffff ? bytes.byteLength - o - 8 : size;
      return byteRate > 0 ? n / byteRate : null;
    }
    o += 8 + size + (size & 1);
  }
  return null;
}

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
    const long = wavSeconds(bytes);
    if (long !== null && long > MAX_PEAKS_SECONDS) throw tooLong(long); // before any allocation
    const audio = await deps.decode(bytes);
    const len = audio.channels[0]?.length ?? 0;
    if (len / audio.sampleRate > MAX_PEAKS_SECONDS) throw tooLong(len / audio.sampleRate);
    const job = createPeaksJob(audio.channels, audio.sampleRate);
    while (!stepPeaksJob(job)) await deps.idle();
    return finishPeaks(job);
  })();
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
  return p;
}
