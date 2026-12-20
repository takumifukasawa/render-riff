import { describe, expect, it } from 'vitest';
import { computePeaks, createPeaksJob, drawWaveform, finishPeaks, stepPeaksJob } from './waveform';

/**
 * CA5 bench (decision 0037 §9): a 5 min stereo file's peaks run in slices of <= 4 ms (+ slack), and
 * a lane redraw of a 2000 px view costs <= 1 ms. Thresholds have slack for a loaded machine.
 */
const RATE = 48000;
const SECONDS = 300;
const data = [0, 1].map((c) =>
  Float32Array.from(
    { length: RATE * SECONDS },
    (_, i) => Math.sin((i + c * 7) / 20) * (0.3 + (i % 5000) / 7000),
  ),
);

describe('waveform bench', () => {
  it('peaks of a 5 min stereo file: every slice stays within the 4 ms budget (+ slack)', () => {
    const job = createPeaksJob(data, RATE);
    let worst = 0;
    let slices = 0;
    for (;;) {
      const t0 = performance.now();
      const done = stepPeaksJob(job, 4);
      worst = Math.max(worst, performance.now() - t0);
      slices++;
      if (done) break;
    }
    const peaks = finishPeaks(job);
    console.log(`waveform peaks: ${slices} slices, worst ${worst.toFixed(2)} ms`);
    expect(peaks.fine.min.length).toBe(Math.ceil((RATE * SECONDS) / 256));
    expect(worst).toBeLessThan(12);
  });

  it('lane redraw of a 2000 px view <= 1 ms (zoomed out whole file, and zoomed in)', () => {
    const peaks = computePeaks(data, RATE);
    const fills: number[] = [];
    const ctx = {
      fillStyle: '',
      fillRect: () => fills.push(1),
    } as unknown as CanvasRenderingContext2D;
    for (const pxPerTick of [2000 / (SECONDS * 240), 0.5, 8]) {
      const view = {
        viewport: { originTick: 0, pxPerTick },
        tickResolution: 240,
        offset: 0,
        w: 2000,
        h: 48,
        color: '#fff',
      };
      for (let i = 0; i < 20; i++) drawWaveform(ctx, peaks, view); // warm up
      const n = 200;
      const t0 = performance.now();
      for (let i = 0; i < n; i++) drawWaveform(ctx, peaks, view);
      const per = (performance.now() - t0) / n;
      console.log(
        `waveform redraw 2000 px @ ${pxPerTick.toFixed(4)} px/tick: ${per.toFixed(3)} ms`,
      );
      expect(per).toBeLessThan(1);
    }
  });
});
