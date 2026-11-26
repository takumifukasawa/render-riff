import { describe, expect, it } from 'vitest';
import { runExample } from './cpu-sim';

describe('field example', () => {
  it('splats, decays and diffuses; the avoid step moves away from the density', () => {
    const lines: string[] = [];
    const r = runExample((l) => lines.push(l));
    expect(r.totalAfterSplat).toBeGreaterThan(100);
    expect(r.totalAfterDecay).toBeLessThan(r.totalAfterSplat);
    expect(r.totalAfterDecay).toBeGreaterThan(0);
    // diffusion spreads the ring: more than one density level appears in the slice
    expect(new Set(r.slice.replace(/\n/g, '')).size).toBeGreaterThan(2);
    expect(r.avoidedZ).not.toBe(r.startZ);
    expect(lines[0]).toMatch(/^splat: 32x20x32 cells/);
  });
});
