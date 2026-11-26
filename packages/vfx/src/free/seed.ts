import { FREE_PARTICLE_FLOATS } from './layout';

/** mulberry32: small deterministic PRNG in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Initial particle state, deterministic for `seed`: positions in a spherical
 * shell (radius 0.2..1.5, w = 1), velocities tangential around +Y (w = 0).
 * Layout per particle: position vec4 @0, velocity vec4 @16 (32 bytes).
 */
export function seedFreeParticles(count: number, seed = 1): Float32Array<ArrayBuffer> {
  const rand = mulberry32(seed);
  const out = new Float32Array(count * FREE_PARTICLE_FLOATS);
  for (let i = 0; i < count; i++) {
    const o = i * FREE_PARTICLE_FLOATS;
    // Uniform direction on the sphere, radius biased toward the shell.
    const z = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const s = Math.sqrt(1 - z * z);
    const r = 0.2 + 1.3 * Math.cbrt(rand());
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
  return out;
}
