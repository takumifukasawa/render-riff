import { describe, expect, it } from 'vitest';
import { median, percentile, summarize } from './stats';

describe('stats', () => {
  it('median: middle value / mean of the two middle values, input order irrelevant', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([7])).toBe(7);
  });

  it('percentile uses the nearest-rank method (ceil(p*n)-th smallest)', () => {
    const v = Array.from({ length: 20 }, (_, i) => i + 1); // 1..20
    expect(percentile(v, 0.95)).toBe(19); // ceil(0.95*20) = 19th
    expect(percentile(v, 1)).toBe(20);
    expect(percentile(v, 0)).toBe(1);
    expect(percentile([10, 20, 30], 0.95)).toBe(30); // ceil(2.85) = 3rd
    expect(percentile([9], 0.95)).toBe(9);
  });

  it('empty input has no statistics', () => {
    expect(median([])).toBeNull();
    expect(percentile([], 0.95)).toBeNull();
    expect(summarize([])).toEqual({ count: 0, median: null, p95: null });
  });

  it('summarize does not mutate its input', () => {
    const v = [3, 1, 2];
    expect(summarize(v)).toEqual({ count: 3, median: 2, p95: 3 });
    expect(v).toEqual([3, 1, 2]);
  });
});
