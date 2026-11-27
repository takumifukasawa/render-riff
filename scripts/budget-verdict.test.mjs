import { describe, expect, it } from 'vitest';
import { judgeRow } from './budget-verdict.mjs';

const base = {
  intervalP95: 8.9,
  baselineP95: 8.5,
  over2: 0,
  gpuBusyP95: 1.0,
  vsync: 8.33,
  sampledSeconds: 30,
};

describe('judgeRow (A6)', () => {
  it('passes when every criterion holds', () => {
    const v = judgeRow(base);
    expect(v.ok).toBe(true);
    expect(v.intervalDelta).toBeCloseTo(0.4);
    expect(v.gpuLimit).toBeCloseTo(4.165);
  });
  it('allows exactly baseline + 0.5 ms, not more', () => {
    expect(judgeRow({ ...base, intervalP95: 9.0 }).pass.interval).toBe(true);
    expect(judgeRow({ ...base, intervalP95: 9.01 }).pass.interval).toBe(false);
  });
  it('fails on any interval over 2 vsync', () => {
    const v = judgeRow({ ...base, over2: 1 });
    expect(v.ok).toBe(false);
    expect(v.failed).toEqual(['over2']);
  });
  it('fails when GPU busy exceeds half a frame', () => {
    expect(judgeRow({ ...base, gpuBusyP95: 4.2 }).failed).toEqual(['gpu']);
  });
  it('does not judge GPU busy when judgeGpu is false', () => {
    expect(judgeRow({ ...base, gpuBusyP95: 9, judgeGpu: false }).ok).toBe(true);
  });
  it('accepts 29.9 s of intervals from a 30 s window', () => {
    expect(judgeRow({ ...base, sampledSeconds: 29.9 }).ok).toBe(true);
  });
  it('is not ok without a baseline or with a sample shorter than 30 s', () => {
    const noBase = judgeRow({ ...base, baselineP95: null });
    expect(noBase.ok).toBe(false);
    expect(noBase.unknown).toEqual(['interval']);
    expect(judgeRow({ ...base, sampledSeconds: 29 }).failed).toEqual([
      'duration',
    ]);
  });
});
