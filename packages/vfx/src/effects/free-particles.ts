/**
 * The "free particles" effect (stage 1's 1,000,000 particles as a VFX lane): no depth spawn, no
 * lifetime kill, no alive lists. All particles exist from the start (deterministic seeding,
 * `seedFreeParticles`) and are integrated every frame by the editable GLSL
 * `vec3 acceleration(vec3 position, vec3 velocity, float time)` (+ `audio[8]` / `midi[16]`),
 * the stage-1 template kind kept as this lane's editable function (decision: docs/architecture.md
 * "Free-particles lane"). It is not graph-shaped data (`EffectDef`) because it has no
 * spawn / initialize / update-block stages; the lane registry (`app editor/functions`) lists it
 * next to the graph lanes' `update`.
 */
import { FREE_LAYOUT } from '../free/layout';

export const FREE_PARTICLES_EFFECT = {
  id: 'free-particles',
  name: 'Free particles',
  /** Stage-1 count; the compiled fixture has it as a template constant (PARTICLE_COUNT). */
  count: FREE_LAYOUT.defaultParticleCount,
  seed: 1,
  /** The editable function: fragment id of the stage-1 particle template. */
  fragmentId: FREE_LAYOUT.accelerationFragmentId,
  signature: 'vec3 acceleration(vec3 position, vec3 velocity, float time)',
} as const;
