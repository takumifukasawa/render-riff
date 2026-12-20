import { describe, expect, it } from 'vitest';
import {
  PEAK_SAMPLES,
  PEAK_SAMPLES_COARSE,
  audioEndTick,
  computePeaks,
  createPeaksJob,
  drawWaveform,
  finishPeaks,
  levelFor,
  peaksKey,
  peaksSeconds,
  stepPeaksJob,
} from './waveform';

const sine = (n: number, amp = 1): Float32Array =>
  Float32Array.from({ length: n }, (_, i) => Math.sin(i / 10) * amp);

type Rect = [number, number, number, number];
const fakeCtx = () => {
  const rects: Rect[] = [];
  const ctx = {
    fillStyle: '',
    fillRect: (x: number, y: number, w: number, h: number) => void rects.push([x, y, w, h]),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, rects };
};

describe('peaks', () => {
  it('min / max per 256 samples, mono over the channels, coarse from fine', () => {
    const l = new Float32Array(PEAK_SAMPLES * 3 + 10);
    const r = new Float32Array(PEAK_SAMPLES * 3 + 10);
    l[5] = 0.5;
    r[PEAK_SAMPLES + 3] = -0.75;
    l[PEAK_SAMPLES * 3 + 2] = 0.25;
    const p = computePeaks([l, r], 48000);
    expect(p.length).toBe(PEAK_SAMPLES * 3 + 10);
    expect(p.fine.min.length).toBe(4);
    expect([...p.fine.max]).toEqual([0.5, 0, 0, 0.25]);
    expect([...p.fine.min]).toEqual([0, -0.75, 0, 0]);
    expect(p.coarse.samplesPerPeak).toBe(PEAK_SAMPLES_COARSE);
    expect(p.coarse.min.length).toBe(1);
    expect(p.coarse.max[0]).toBe(0.5);
    expect(p.coarse.min[0]).toBe(-0.75);
  });

  it('an empty file has no peaks', () => {
    const p = computePeaks([new Float32Array(0)], 44100);
    expect(p.fine.min.length).toBe(0);
    expect(peaksSeconds(p)).toBe(0);
  });

  it('a sliced job gives the same peaks as the one-shot and yields between slices', () => {
    const data = [sine(PEAK_SAMPLES * 500), sine(PEAK_SAMPLES * 500, 0.5)];
    const job = createPeaksJob(data, 48000);
    let t = 0;
    let slices = 0;
    // a fake clock: every check is 1 ms later, budget 2 ms -> a slice stops after a few checks
    while (!stepPeaksJob(job, 2, () => t++)) slices++;
    expect(slices).toBeGreaterThan(1);
    const sliced = finishPeaks(job);
    const whole = computePeaks(data, 48000);
    expect(sliced.fine.min).toEqual(whole.fine.min);
    expect(sliced.fine.max).toEqual(whole.fine.max);
    expect(sliced.coarse.max).toEqual(whole.coarse.max);
  });

  it('the cache key changes with the file and the mtime', () => {
    expect(peaksKey('audio/a.wav', 10)).toBe(peaksKey('audio/a.wav', 10.4));
    expect(peaksKey('audio/a.wav', 10)).not.toBe(peaksKey('audio/a.wav', 11));
    expect(peaksKey('audio/a.wav', 10)).not.toBe(peaksKey('audio/b.wav', 10));
  });

  it('seconds and end tick', () => {
    const p = computePeaks([new Float32Array(48000 * 2)], 48000);
    expect(peaksSeconds(p)).toBe(2);
    expect(audioEndTick(p, 100, 240)).toBe(580);
  });
});

describe('drawWaveform', () => {
  const p = computePeaks([sine(48000 * 4)], 48000); // 4 s
  const view = (over = {}) => ({
    viewport: { originTick: 0, pxPerTick: 0.5 },
    tickResolution: 240,
    offset: 0,
    w: 2000,
    h: 48,
    color: '#fff',
    ...over,
  });

  it('draws one bar per pixel column of the audio span, aligned to the ticks', () => {
    const { ctx, rects } = fakeCtx();
    drawWaveform(ctx, p, view());
    // 4 s = 960 ticks = 480 px
    expect(rects.length).toBe(480);
    expect(rects[0]![0]).toBe(0);
    expect(rects[479]![0]).toBe(479);
    for (const [, y, w, h] of rects) {
      expect(w).toBe(1);
      expect(h).toBeGreaterThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y + h).toBeLessThanOrEqual(48 + 1);
    }
  });

  it('follows offset: negative skips the start, positive starts later', () => {
    const a = fakeCtx();
    drawWaveform(a.ctx, p, view({ offset: 240 })); // second 0 at tick 240 = x 120
    expect(a.rects[0]![0]).toBe(120);
    expect(a.rects.length).toBe(480);
    const b = fakeCtx();
    drawWaveform(b.ctx, p, view({ offset: -240 })); // 1 s skipped: 360 px visible
    expect(b.rects[0]![0]).toBe(0);
    expect(b.rects.length).toBe(360);
  });

  it('draws only the visible part, and nothing for an empty file or a view past the end', () => {
    const a = fakeCtx();
    drawWaveform(a.ctx, p, view({ viewport: { originTick: 480, pxPerTick: 0.5 }, w: 100 }));
    expect(a.rects.length).toBe(100);
    const b = fakeCtx();
    drawWaveform(b.ctx, p, view({ viewport: { originTick: 5000, pxPerTick: 0.5 } }));
    expect(b.rects.length).toBe(0);
    const c = fakeCtx();
    drawWaveform(c.ctx, computePeaks([new Float32Array(0)], 48000), view());
    expect(c.rects.length).toBe(0);
  });

  it('picks the coarse level zoomed out and the fine one zoomed in', () => {
    expect(levelFor(p, PEAK_SAMPLES * 2)).toBe(p.coarse);
    expect(levelFor(p, PEAK_SAMPLES)).toBe(p.fine);
  });

  it('a loud file reaches the full height, silence stays one px visible', () => {
    const loud = computePeaks(
      [Float32Array.from({ length: 4800 }, (_, i) => (i % 2 ? 1 : -1))],
      48000,
    );
    const a = fakeCtx();
    drawWaveform(a.ctx, loud, view({ viewport: { originTick: 0, pxPerTick: 4 } }));
    expect(a.rects[0]![3]).toBeGreaterThan(40);
    const quiet = computePeaks([new Float32Array(4800)], 48000);
    const b = fakeCtx();
    drawWaveform(b.ctx, quiet, view({ viewport: { originTick: 0, pxPerTick: 4 } }));
    expect(b.rects[0]![3]).toBe(1);
  });
});
