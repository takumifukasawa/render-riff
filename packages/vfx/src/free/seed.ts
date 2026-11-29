import { FREE_LAYOUT, FREE_PARTICLE_FLOATS } from './layout';

/**
 * The n-th draw (1-based) of mulberry32(seed), in [0, 1). mulberry32 is counter based: its state
 * after n steps is `seed + n * 0x6D2B79F5` (mod 2^32), so any draw can be computed directly. The
 * particle template (crates/shader-compiler/src/template.rs, `renderRiffRand`) computes the same
 * u32 hash on the GPU to re-seed one particle (R416).
 */
export function freeSpawnRand(seed: number, n: number): number {
  let t = ((seed >>> 0) + Math.imul(n >>> 0, 0x6d2b79f5)) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * Particle `i` of the deterministic spawn into `out[o..o+8)`: position in a spherical shell
 * (radius 0.2..1.5, w = 1), velocity tangential around +Y (w = 0). Particle i uses draws
 * 3i+1..3i+3 (the order the sequential generator had).
 */
export function spawnFreeParticle(out: Float32Array, o: number, i: number, seed: number): void {
  const n = Math.imul(i >>> 0, 3) >>> 0;
  // Uniform direction on the sphere, radius biased toward the shell.
  const z = freeSpawnRand(seed, n + 1) * 2 - 1;
  const phi = freeSpawnRand(seed, n + 2) * Math.PI * 2;
  const s = Math.sqrt(1 - z * z);
  const r = 0.2 + 1.3 * Math.cbrt(freeSpawnRand(seed, n + 3));
  const x = s * Math.cos(phi) * r;
  const y = z * r;
  const zz = s * Math.sin(phi) * r;
  out[o] = x;
  out[o + 1] = y;
  out[o + 2] = zz;
  out[o + 3] = 1;
  // cross((0,1,0), p) = (p.z, 0, -p.x)
  out[o + 4] = zz;
  out[o + 5] = 0;
  out[o + 6] = -x;
  out[o + 7] = 0;
}

/**
 * Initial particle state, deterministic for `seed` (spawnFreeParticle per index).
 * Layout per particle: position vec4 @0, velocity vec4 @16 (32 bytes).
 */
export function seedFreeParticles(
  count: number,
  seed: number = FREE_LAYOUT.particleSeed,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(count * FREE_PARTICLE_FLOATS);
  for (let i = 0; i < count; i++) spawnFreeParticle(out, i * FREE_PARTICLE_FLOATS, i, seed);
  return out;
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
/** Biased f32 exponent of `x` after rounding to f32 (255 = Inf / NaN). */
const exponent = (x: number): number => {
  f32[0] = x;
  return (u32[0]! >>> 23) & 0xff;
};
const BOUND_EXP = 127 + FREE_LAYOUT.reseedBoundExp;

/**
 * CPU reference of the template's re-seed predicate (`renderRiffNeedsReseed`, R416), on f32
 * values: a position component with |x| >= 2^reseedBoundExp m (1,048,576) or Inf / NaN, or a
 * velocity component that is Inf / NaN. Tested on the exponent bits, as on the GPU (fast-math
 * shader compilers may fold `x != x`).
 */
export function freeNeedsReseed(p: ArrayLike<number>, v: ArrayLike<number>): boolean {
  for (let k = 0; k < 3; k++) {
    if (exponent(p[k]!) >= BOUND_EXP) return true;
    if (exponent(v[k]!) === 255) return true;
  }
  return false;
}
