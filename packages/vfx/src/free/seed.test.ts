import { describe, expect, it } from 'vitest';
import { FREE_LAYOUT, FREE_PARTICLE_FLOATS } from './layout';
import { freeNeedsReseed, freeSpawnRand, seedFreeParticles, spawnFreeParticle } from './seed';

describe('seedFreeParticles', () => {
  it('is deterministic for a seed and differs across seeds', () => {
    const a = seedFreeParticles(1000, 7);
    expect(a).toEqual(seedFreeParticles(1000, 7));
    expect(a).not.toEqual(seedFreeParticles(1000, 8));
  });

  it('fills position/velocity vec4 per particle with finite values', () => {
    const n = 4096;
    const d = seedFreeParticles(n, 1);
    expect(d.length).toBe(n * FREE_PARTICLE_FLOATS);
    for (let i = 0; i < n; i++) {
      const o = i * FREE_PARTICLE_FLOATS;
      expect(d[o + 3]).toBe(1); // position.w
      expect(d[o + 7]).toBe(0); // velocity.w
      const r = Math.hypot(d[o]!, d[o + 1]!, d[o + 2]!);
      expect(r).toBeGreaterThan(0);
      expect(r).toBeLessThanOrEqual(1.5);
    }
    expect(d.every(Number.isFinite)).toBe(true);
  });
});

/** The pre-R416 sequential implementation, kept as the reference the per-index rule must equal. */
function legacyRand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function legacySeed(count: number, seed: number): Float32Array {
  const rand = legacyRand(seed);
  const out = new Float32Array(count * FREE_PARTICLE_FLOATS);
  for (let i = 0; i < count; i++) {
    const o = i * FREE_PARTICLE_FLOATS;
    const z = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const s = Math.sqrt(1 - z * z);
    const r = 0.2 + 1.3 * Math.cbrt(rand());
    const x = s * Math.cos(phi) * r;
    const zz = s * Math.sin(phi) * r;
    out.set([x, z * r, zz, 1, zz, 0, -x, 0], o);
  }
  return out;
}

describe('per-index spawn (R416: the template re-seeds one particle with the same rule)', () => {
  it('seedFreeParticles equals the sequential mulberry32 rule', () => {
    for (const seed of [1, 7, 0xffffffff])
      expect(seedFreeParticles(2000, seed)).toEqual(legacySeed(2000, seed));
  });

  it('freeSpawnRand(seed, n) is the n-th draw (1-based) of mulberry32(seed)', () => {
    for (const seed of [1, 12345]) {
      const rand = legacyRand(seed);
      for (let n = 1; n <= 50; n++) expect(freeSpawnRand(seed, n)).toBe(rand());
    }
  });

  it('spawnFreeParticle(i) is particle i of seedFreeParticles (also at large indices)', () => {
    const n = 5000;
    const all = seedFreeParticles(n, FREE_LAYOUT.particleSeed);
    const out = new Float32Array(FREE_PARTICLE_FLOATS);
    for (const i of [0, 1, 63, 4999]) {
      spawnFreeParticle(out, 0, i, FREE_LAYOUT.particleSeed);
      expect(out).toEqual(all.subarray(i * FREE_PARTICLE_FLOATS, (i + 1) * FREE_PARTICLE_FLOATS));
    }
    // index 999,999: 3i + 3 > 2^21, still exact (Math.imul wraps like the GPU's u32)
    spawnFreeParticle(out, 0, 999_999, 1);
    const last = seedFreeParticles(1_000_000, 1).subarray(999_999 * 8);
    expect(out).toEqual(last);
  });
});

describe('freeNeedsReseed (CPU reference of the template predicate, R416)', () => {
  const B = 2 ** FREE_LAYOUT.reseedBoundExp; // 1,048,576 m
  const ok: [number, number, number] = [0.5, -1, 2];
  it('keeps finite particles inside the bound', () => {
    expect(freeNeedsReseed(ok, ok)).toBe(false);
    expect(freeNeedsReseed([Math.fround(B * 0.9999999), 0, -1e5], [1e30, -1e30, 0])).toBe(false);
    expect(freeNeedsReseed([1e-45, -0, 0], [1e-40, 0, 0])).toBe(false); // subnormals / -0
  });
  it('re-seeds a position at or beyond 2^20 m on any axis, or non-finite', () => {
    expect(freeNeedsReseed([B, 0, 0], ok)).toBe(true);
    expect(freeNeedsReseed([0, -B, 0], ok)).toBe(true);
    expect(freeNeedsReseed([0, 0, 1.6e37], ok)).toBe(true);
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(freeNeedsReseed([bad, 0, 0], ok)).toBe(true);
      expect(freeNeedsReseed([0, 0, bad], ok)).toBe(true);
    }
  });
  it('re-seeds a non-finite velocity (a large finite one stays)', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(freeNeedsReseed(ok, [bad, 0, 0])).toBe(true);
      expect(freeNeedsReseed(ok, [0, bad, 0])).toBe(true);
    }
    expect(freeNeedsReseed(ok, [3.4e38, 0, 0])).toBe(false);
  });
  it('a value that overflows only in f32 counts (the GPU stores f32)', () => {
    expect(freeNeedsReseed([1e39, 0, 0], ok)).toBe(true); // fround -> Infinity
    expect(freeNeedsReseed(ok, [1e39, 0, 0])).toBe(true);
  });
});
