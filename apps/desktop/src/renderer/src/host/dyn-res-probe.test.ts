import { describe, expect, it } from 'vitest';
import { diffStat, dynResPattern } from './dyn-res-probe';

describe('dyn-res probe helpers (T419c)', () => {
  it('diffStat: max / mean absolute difference; sizes must match', () => {
    expect(diffStat([0, 1, 2, 3], [0, 1, 2, 3])).toEqual({ max: 0, mean: 0 });
    expect(diffStat([0, 1, 2, 3], [1, 1, 2, 0])).toEqual({ max: 3, mean: 1 });
    expect(() => diffStat([0], [0, 1])).toThrow(/sizes differ/);
  });

  it('pattern: finite, opaque, with a bright block at the centre', () => {
    const p = dynResPattern(128, 72);
    expect(p.length).toBe(128 * 72 * 4);
    expect(p.every(Number.isFinite)).toBe(true);
    expect(p[(36 * 128 + 64) * 4]).toBe(6);
    expect(p[3]).toBe(1);
  });
});
