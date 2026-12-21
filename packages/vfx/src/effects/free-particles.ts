/**
 * The "free particles" effect (stage 1's 1,000,000 particles).
 *
 * `FREE_PARTICLES_EFFECT`: the stage-1 lane as the Engine runs it today (the particle template's
 * editable GLSL `vec3 acceleration(vec3 position, vec3 velocity, float time)` + `audio[8]` /
 * `midi[16]`, decision: docs/architecture.md "Free-particles lane").
 *
 * G2c: `FREE_PARTICLES_VFX` is the same simulation as an ordinary effect in emitter mode
 * (`free-particles.vfx.json`): `FillToCapacity` fills the pool on the first step and never kills,
 * `FreeSpawn` seeds slot i with spawn i (seedFreeParticles), R416 re-seeds in place, and
 * `acceleration()` is the custom module file `vfx/freeParticlesAcceleration.glsl`
 * (`accelerationModuleSource` wraps the stage-1 function text: the stage-1 globals, then the
 * function as written, then `module()` doing the stage-1 step `v += a * dt; p += v * dt`).
 */
import type { EffectDef } from '../schema';
import { FREE_LAYOUT } from '../free/layout';
import freeParticlesJson from './free-particles.vfx.json' with { type: 'json' };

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

/** G2c: the effect file (schema v2). */
export const FREE_PARTICLES_VFX = freeParticlesJson as unknown as EffectDef;

/** G2c: the module file the effect's update stack names (in the project's `vfx/`). */
export const FREE_ACCELERATION_MODULE_FILE = 'freeParticlesAcceleration.glsl';

const BEGIN = '// ---- acceleration() (stage 1 acceleration.glsl; edit below) ----\n';
const END = '// ---- step: the stage-1 order, v += a * dt; p += v * dt ----\n';

const HEADER = `/* rr-module
{
  "doc": "Free particles: acceleration(position, velocity, time) in m/s^2, the stage-1 function. Globals as in stage 1: time, deltaTime, timelineTime, timelineDeltaTime (= the lane clock), resolution, audio[8], midi[16] (0 until the host feeds them).",
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.position", "particle.velocity"]
}
*/
float time;
float deltaTime;
float timelineTime;
float timelineDeltaTime;
vec2 resolution;
float audio[8];
float midi[16];
${BEGIN}`;

/**
 * The post kernel integrates `p += v * dt` before the modules (G2a). The stage-1 step evaluates
 * the acceleration at the position before the step and then moves by the NEW velocity, so the
 * module takes the integration back for the call (p0) and adds the velocity change's share.
 */
const FOOTER = `${END}void rrFreeClock(float t, float dt) {
    time = t;
    deltaTime = dt;
    timelineTime = t;
    timelineDeltaTime = dt;
}
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    rrFreeClock(time, deltaTime);
    vec3 v0 = particle.velocity.xyz;
    vec3 p0 = particle.position.xyz - v0 * deltaTime;
    vec3 dv = acceleration(p0, v0, time) * deltaTime;
    particle.velocity.xyz = v0 + dv;
    particle.position.xyz += dv * deltaTime;
}
`;

/** Lines of the module file before the first line of the acceleration text (editor line mapping). */
export const ACCELERATION_LINE_OFFSET = HEADER.split('\n').length - 1;

/** UTF-16 offset (= UTF-8 byte offset: the header is ASCII) of the acceleration text in the module file. */
export const ACCELERATION_TEXT_START = HEADER.length;

/** The stack entry id of the acceleration module in `free-particles.vfx.json`. */
export const FREE_ACCELERATION_ENTRY = 'acceleration';

/** The module file for a stage-1 `acceleration()` text (kept verbatim between the markers). */
export function accelerationModuleSource(acceleration: string): string {
  const body = acceleration.endsWith('\n') ? acceleration : `${acceleration}\n`;
  return `${HEADER}${body}${FOOTER}`;
}

/** The acceleration text of a module file written by `accelerationModuleSource`; null if not one. */
export function accelerationOfModuleSource(source: string): string | null {
  const a = source.indexOf(BEGIN);
  const b = source.indexOf(END);
  if (a < 0 || b < a) return null;
  return source.slice(a + BEGIN.length, b);
}

/** The stage-1 default acceleration (sketches/default/acceleration.glsl, main sketch-files.ts). */
export const DEFAULT_FREE_ACCELERATION = `// Default acceleration: spring toward the origin, steer toward a swirl around +Y,
// and a time-varying sine flow so the motion is visible. The flow depends on all three
// coordinates, so neighbouring particles keep drifting apart: without it every particle
// ends on one trajectory after ~10 min and the GPU stalls drawing them into the same
// pixels (P01, default-spread.test.ts).
vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 toCenter = -position * 1.5;
    vec3 swirl = cross(vec3(0.0, 1.0, 0.0), position) * 1.2;
    vec3 flow = vec3(
        sin(position.y * 3.0 + time),
        sin(position.z * 3.0 + time * 1.3),
        sin(position.x * 3.0 + time * 0.7)
    );
    return toCenter + (swirl - velocity) * 0.6 + flow;
}
`;

/** The default module file (`vfx/freeParticlesAcceleration.glsl` of the sample project). */
export const FREE_ACCELERATION_MODULE = accelerationModuleSource(DEFAULT_FREE_ACCELERATION);
