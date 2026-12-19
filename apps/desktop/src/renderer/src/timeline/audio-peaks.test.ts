import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearPeaksCache, loadPeaks, peaksFailure, type PeaksDeps } from './audio-peaks';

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
