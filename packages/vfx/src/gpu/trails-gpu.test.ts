import { describe, expect, it } from 'vitest';
import { keepRingTrailsGpu } from './trails-gpu';

describe('keepRingTrailsGpu (G1b)', () => {
  const c = { stripCount: 512, points: 32, eventCapacity: 16_384 };
  it('keeps the strip ring and event buffers when stripCount / points / eventCapacity match', () => {
    expect(keepRingTrailsGpu(c, { ...c })).toBe(true);
  });
  it.each(['stripCount', 'points', 'eventCapacity'] as const)('resets when %s changes', (k) => {
    expect(keepRingTrailsGpu(c, { ...c, [k]: c[k] * 2 })).toBe(false);
  });
});
