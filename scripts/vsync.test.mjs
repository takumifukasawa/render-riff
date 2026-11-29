import { describe, expect, it } from 'vitest';
import { classifyVsyncs, medianOf } from './vsync.mjs';

const V = 8.3; // 120 Hz

describe('classifyVsyncs (Q96 / F407)', () => {
  it('16.6 ms at an 8.3 ms vsync is 2 vsyncs: logged, not over', () => {
    const r = classifyVsyncs([V, 16.6], V);
    expect(r.twoVsync).toEqual([16.6]);
    expect(r.over).toEqual([]);
  });
  it('17.0 ms (jitter) is still 2 vsyncs', () => {
    const r = classifyVsyncs([V, 17.0, 18.9], V);
    expect(r.twoVsync).toEqual([17.0, 18.9]);
    expect(r.over).toEqual([]);
  });
  it('20.9 ms is 3 vsyncs and fails', () => {
    const r = classifyVsyncs([V, 20.9], V);
    expect(r.over).toEqual([20.9]);
    expect(r.twoVsync).toEqual([]);
  });
  it('boundaries: 1.5x is 1 vsync, 2.5x is 2 vsyncs, above 2.5x is over', () => {
    const r = classifyVsyncs([1.5 * V, 1.5 * V + 0.01, 2.5 * V, 2.5 * V + 0.01], V);
    expect(r.twoVsync).toEqual([1.5 * V + 0.01, 2.5 * V]);
    expect(r.over).toEqual([2.5 * V + 0.01]);
  });
  it('defaults the vsync to the median of the intervals', () => {
    const r = classifyVsyncs([8, 8, 8, 8, 17, 30]);
    expect(r.vsync).toBe(8);
    expect(r.twoVsync).toEqual([17]);
    expect(r.over).toEqual([30]);
  });
  it('medianOf', () => {
    expect(medianOf([3, 1, 2])).toBe(2);
    expect(medianOf([])).toBe(0);
  });
});
