import { describe, expect, it } from 'vitest';
import { hostTimings } from '../host/render-host';
import { timingsHeadline, timingsLines } from './timings-model';

describe('HUD timings', () => {
  it('hostTimings copies the graph timings as plain data', () => {
    const t = hostTimings({
      source: 'gpu',
      frameSpanMs: 3.456,
      frameSpanMsRaw: 3,
      passes: {
        'stage3/bloom': { gpuMs: 0.5, gpuMsRaw: 0.4, cpuMs: 0.1 },
        'stage3/grade': { gpuMs: null, gpuMsRaw: null, cpuMs: 0.02 },
      },
    });
    expect(t).toEqual({
      source: 'gpu',
      frameSpanMs: 3.456,
      passes: [
        { name: 'stage3/bloom', gpuMs: 0.5, cpuMs: 0.1 },
        { name: 'stage3/grade', gpuMs: null, cpuMs: 0.02 },
      ],
    });
    expect(hostTimings(null)).toEqual({ source: 'none', frameSpanMs: null, passes: [] });
  });

  it('lines list the slowest pass first and say when there is no GPU data', () => {
    const t = hostTimings({
      source: 'none',
      frameSpanMs: null,
      frameSpanMsRaw: null,
      passes: {
        a: { gpuMs: null, gpuMsRaw: null, cpuMs: 0.1 },
        b: { gpuMs: 1.234, gpuMsRaw: 1, cpuMs: 0.05 },
      },
    });
    expect(timingsLines(t)).toEqual(['b  gpu 1.23 ms  cpu 0.05 ms', 'a  gpu - ms  cpu 0.10 ms']);
    expect(timingsHeadline(t)).toContain('no timestamp-query');
    expect(timingsHeadline(undefined)).toBe('no timings yet');
    expect(timingsLines(undefined)).toEqual([]);
  });
});
