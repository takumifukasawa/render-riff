import { describe, expect, it } from 'vitest';
import { PARTICLE_FLOATS } from './layout';
import { seedParticles } from './particles';

describe('seedParticles', () => {
  it('is deterministic for a seed and differs across seeds', () => {
    const a = seedParticles(1000, 7);
    expect(a).toEqual(seedParticles(1000, 7));
    expect(a).not.toEqual(seedParticles(1000, 8));
  });

  it('fills position/velocity vec4 per particle with finite values', () => {
    const n = 4096;
    const d = seedParticles(n, 1);
    expect(d.length).toBe(n * PARTICLE_FLOATS);
    for (let i = 0; i < n; i++) {
      const o = i * PARTICLE_FLOATS;
      expect(d[o + 3]).toBe(1); // position.w
      expect(d[o + 7]).toBe(0); // velocity.w
      const r = Math.hypot(d[o]!, d[o + 1]!, d[o + 2]!);
      expect(r).toBeGreaterThan(0);
      expect(r).toBeLessThanOrEqual(1.5);
    }
    expect(d.every(Number.isFinite)).toBe(true);
  });
});
