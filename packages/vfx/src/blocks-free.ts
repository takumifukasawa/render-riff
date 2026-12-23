/**
 * G2c: the modules of the free-particles effect (stage 1's 1,000,000 particles as an ordinary
 * effect in emitter mode, effects/free-particles.ts).
 *
 * - `FillToCapacity` (emitter, CPU): requests the whole capacity every step; the GPU caps the
 *   request by the free slots, so the first step fills the pool and later steps spawn nothing
 *   (no module kills).
 * - `FreeSpawn` (initialize, position source): the stage-1 deterministic spawn of the particle's
 *   SLOT (`spawnFreeParticle` in free/seed.ts, the template's `renderRiffSpawn`): position in a
 *   spherical shell (radius 0.2..1.5), velocity tangential around +Y. `seedsSlot`: the spawn
 *   kernel takes the slot before calling it, and R416 / `particles.reset` re-seed in place with
 *   it, so slot i always restarts at spawn i (what `particles.reset` and the e2e compare with).
 * - `OutputFreePoint` (render, VI4): the look of the Engine's own draw (free/render.ts) on an
 *   lane: what draws `freeParticles` and its copies in Stage 3. Only the stage-1 view does not use
 *   it: the Engine draws its own particles there with free/render.ts (1 px points, no params).
 */
import { srgbToLinear } from '@render-riff/gpu-pass';
import type { BlockDef, ParamDef } from './blocks';
import { EMISSIVE_PARAM } from './emissive';
import { FREE_LAYOUT } from './free/layout';
import { FREE_COLOR, FREE_WORLD_DEFAULTS } from './free/world';

const FILL_TO_CAPACITY: BlockDef = {
  id: 'FillToCapacity',
  stage: 'emitter',
  doc:
    'Spawn request = the capacity every step (capped by the free slots on the GPU): the pool fills ' +
    'on the first step and stays full. Throttle does not scale it. No shader.',
  reads: [],
  writes: [],
  inputs: [],
  outputs: [],
  params: [],
  wgsl: '',
};

const FREE_SPAWN: BlockDef = {
  id: 'FreeSpawn',
  stage: 'initialize',
  doc:
    'Spawn position source without a capture: the deterministic stage-1 spawn of the slot ' +
    '(mulberry32(seed), draws 3*slot+1..3*slot+3): position in a shell of radius 0.2..1.5, ' +
    'velocity tangential around +Y. R416 and particles.reset re-seed a particle in place with it.',
  reads: ['particle.position', 'particle.velocity'],
  writes: ['particle.position', 'particle.velocity'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'seed',
      doc:
        'Seed of the spawn rule (stage 1: 1). Read when a particle spawns: running particles keep ' +
        'their places until they are reset (command particles.reset, or Stage 3 opened again).',
      type: 'int',
      default: FREE_LAYOUT.particleSeed,
      min: 0,
      max: 16_777_216,
    },
  ],
  positionSource: true,
  seedsSlot: true,
  noCapture: true,
  wgsl: /* wgsl */ `
fn freeSpawnRand(seed: u32, n: u32) -> f32 {
  var t = seed + n * 1831565813u;
  t = (t ^ (t >> 15u)) * (t | 1u);
  t = t ^ (t + (t ^ (t >> 7u)) * (t | 61u));
  return f32(t ^ (t >> 14u)) / 4294967296.0;
}
fn blk_FreeSpawn(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, slot: u32, seedF: f32) {
  let seed = u32(seedF);
  let n = slot * 3u;
  let z = freeSpawnRand(seed, n + 1u) * 2.0 - 1.0;
  let phi = freeSpawnRand(seed, n + 2u) * 6.283185307179586;
  let s = sqrt(max(0.0, 1.0 - z * z));
  let r = 0.2 + 1.3 * pow(freeSpawnRand(seed, n + 3u), 1.0 / 3.0);
  let p = vec3f(s * cos(phi) * r, z * r, s * sin(phi) * r);
  (*pt).position = vec4f(p, (*pt).position.w);
  (*pt).velocity = vec4f(p.z, 0.0, -p.x, (*pt).velocity.w);
}
`,
};

/** `<name>R/G/B`: one linear colour as three live floats, default = the sRGB-authored `srgb`. */
const colorParams = (name: 'slow' | 'fast', at: string, srgb: readonly number[]): ParamDef[] =>
  (['Red', 'Green', 'Blue'] as const).map((c, i): ParamDef => ({
    name: `${name}${c[0]}`,
    doc: `${c} (linear, HDR above 1) of a particle ${at}.`,
    type: 'float',
    default: srgbToLinear(srgb[i]!),
    min: 0,
    max: 16,
    color: { name, channel: (['r', 'g', 'b'] as const)[i]! },
  }));

const OUTPUT_FREE_POINT: BlockDef = {
  id: 'OutputFreePoint',
  stage: 'render',
  doc:
    'Camera-facing quad of pointSize px per particle, additive (no depth write), colour from speed: ' +
    'mix(slow, fast, clamp(speed * 0.6, 0, 1)) * 0.08 * opacity * emissive * particle.color.rgb ' +
    '(particle alpha is not used). The free-particles look. Only the particles whose slot is below ' +
    'capacity * Throttle^2 are drawn (all at Throttle 1). Draws the free particles in Stage 3; the ' +
    'stage-1 view has its own shader and ignores these params.',
  reads: ['particle.position', 'particle.velocity', 'particle.color'],
  writes: [],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'pointSize',
      doc: 'Edge of the quad on screen.',
      unit: 'px',
      type: 'float',
      default: FREE_WORLD_DEFAULTS.pointSize,
      min: 1,
      max: 32,
    },
    {
      name: 'opacity',
      doc: 'Brightness multiplier of the additive colour.',
      unit: 'x',
      type: 'float',
      default: FREE_WORLD_DEFAULTS.opacity,
      min: 0,
      max: 8,
    },
    EMISSIVE_PARAM,
    ...colorParams('slow', 'at rest', FREE_COLOR.slowSrgb),
    ...colorParams('fast', 'at 1.67 m/s and faster', FREE_COLOR.fastSrgb),
  ],
  wgsl: '',
};

export const FREE_BLOCKS: readonly BlockDef[] = [FILL_TO_CAPACITY, FREE_SPAWN, OUTPUT_FREE_POINT];
