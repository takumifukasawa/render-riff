import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_AUDIO_SECONDS } from '../host/engine-service/timeline-audio';
import {
  clearPeaksCache,
  loadPeaks,
  MAX_PEAKS_SECONDS,
  peaksFailure,
  type PeaksDeps,
} from './audio-peaks';

/** A WAV header (44.1 kHz, 16 bit stereo) claiming `seconds` of data; no samples follow. */
function wavHeader(seconds: number): ArrayBuffer {
  const b = new ArrayBuffer(44);
  const v = new DataView(b);
  const tag = (o: number, t: string) =>
    [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint32(28, 44100 * 4, true);
  tag(36, 'data');
  v.setUint32(40, Math.round(seconds * 44100 * 4), true);
  return b;
}

const deps = (over: Partial<PeaksDeps> = {}) => {
  const fetchBytes = vi.fn<PeaksDeps['fetchBytes']>(async () => new ArrayBuffer(8));
  const idle = vi.fn<PeaksDeps['idle']>(async () => {});
  const d: PeaksDeps = {
    fetchBytes,
    decode: async () => ({ channels: [new Float32Array(256 * 600).fill(0.5)], sampleRate: 48000 }),
    idle,
    ...over,
  };
  return { d, fetchBytes: over.fetchBytes ?? fetchBytes, idle };
};

afterEach(clearPeaksCache);

describe('loadPeaks length limit (F6)', () => {
  it('uses the output limit', () => expect(MAX_PEAKS_SECONDS).toBe(MAX_AUDIO_SECONDS));

  it('refuses a WAV over 20 min from its header, without decoding', async () => {
    const decode = vi.fn<PeaksDeps['decode']>();
    const { d } = deps({ fetchBytes: async () => wavHeader(21 * 60), decode });
    await expect(loadPeaks('audio/long.wav', 1, d)).rejects.toThrow('longer than 20 min');
    expect(decode).not.toHaveBeenCalled();
  });

  it('refuses another container over 20 min after the decode, before the peaks', async () => {
    const { d, idle } = deps({
      decode: async () => ({ channels: [new Float32Array(8000 * 61 * 20)], sampleRate: 8000 }),
    });
    await expect(loadPeaks('audio/long.mp3', 1, d)).rejects.toThrow('longer than 20 min');
    expect(idle).not.toHaveBeenCalled();
    expect(peaksFailure(new Error('longer than 20 min (21 min)'))).toContain('longer than 20 min');
  });

  it('loads a WAV under the limit', async () => {
    const { d } = deps({ fetchBytes: async () => wavHeader(60) });
    await expect(loadPeaks('audio/ok.wav', 1, d)).resolves.toBeDefined();
  });
});

describe('loadPeaks', () => {
  it('fetches over rr-audio with the mtime and computes the peaks', async () => {
    const { d, fetchBytes } = deps();
    const p = await loadPeaks('audio/a b.wav', 12, d);
    expect(fetchBytes).toHaveBeenCalledWith('rr-audio://project/audio/a%20b.wav?v=12');
    expect(p.length).toBe(256 * 600);
    expect(p.fine.max[0]).toBe(0.5);
  });

  it('caches per file + mtime and shares a load in progress', async () => {
    const { d, fetchBytes } = deps();
    const [a, b] = await Promise.all([
      loadPeaks('audio/a.wav', 1, d),
      loadPeaks('audio/a.wav', 1, d),
    ]);
    expect(a).toBe(b);
    await loadPeaks('audio/a.wav', 1, d);
    expect(fetchBytes).toHaveBeenCalledTimes(1);
    await loadPeaks('audio/a.wav', 2, d); // changed file
    await loadPeaks('audio/b.wav', 1, d);
    expect(fetchBytes).toHaveBeenCalledTimes(3);
  });

  it('yields between slices of a long file', async () => {
    const { d, idle } = deps({
      decode: async () => ({
        channels: [new Float32Array(48000 * 120).fill(0.1)],
        sampleRate: 48000,
      }),
    });
    await loadPeaks('audio/long.wav', 1, d);
    expect(idle).toHaveBeenCalled();
  });

  it('a failure is not cached: the next call tries again', async () => {
    const fetchBytes = vi
      .fn<PeaksDeps['fetchBytes']>()
      .mockRejectedValueOnce(new Error('HTTP 404'))
      .mockResolvedValue(new ArrayBuffer(8));
    const { d } = deps({ fetchBytes });
    await expect(loadPeaks('audio/a.wav', 1, d)).rejects.toThrow('HTTP 404');
    await loadPeaks('audio/a.wav', 1, d);
    expect(fetchBytes).toHaveBeenCalledTimes(2);
  });

  it('failure texts', () => {
    expect(peaksFailure(new Error('HTTP 404'))).toBe('HTTP 404');
    expect(peaksFailure(new Error('Unable to decode audio data'))).toBe('decode failed');
    expect(peaksFailure(new Error(''))).toBe('decode failed');
  });
});
