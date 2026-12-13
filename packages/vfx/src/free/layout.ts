// TS mirror of the host template GPU layout of the free-particles lane (= the stage-1 particle
// template, crates/shader-compiler/README.md#host-template, `templateLayout()` in the WASM).
// layout.test.ts asserts FREE_LAYOUT deep-equals templateLayout(), so a template
// change that is not mirrored here fails Vitest.

import { FREE_PARTICLES_DEFAULT_COUNT } from '@render-riff/features';
import { resolveTimelineUniforms, type TimelineClock } from '@render-riff/gpu-pass';

export const FREE_LAYOUT = {
  accelerationFragmentId: 'acceleration',
  workgroupSize: 64,
  bindGroup: 0,
  particlesBinding: 0,
  paramsBinding: 1,
  /** R416: `Reseeds` flag buffer (u32; non-zero = a particle was re-seeded since cleared). */
  reseedsBinding: 2,
  /** R416: seed of the spawn rule (seedFreeParticles) the template re-seeds with. */
  particleSeed: 1,
  /** R416: a particle with |position| >= 2^20 m (1,048,576) on any axis is re-seeded. */
  reseedBoundExp: 20,
  /** The catalogue's (`@render-riff/features` lanes.ts). */
  defaultParticleCount: FREE_PARTICLES_DEFAULT_COUNT,
  maxParticleCount: 4_194_240,
  audioLength: 8,
  midiLength: 16,
  particle: {
    size: 32,
    fields: [
      { name: 'position', type: 'vec4', offset: 0, size: 16 },
      { name: 'velocity', type: 'vec4', offset: 16, size: 16 },
    ],
  },
  params: {
    size: 128,
    fields: [
      { name: 'time', type: 'float', offset: 0, size: 4 },
      { name: 'deltaTime', type: 'float', offset: 4, size: 4 },
      { name: 'resolution', type: 'vec2', offset: 8, size: 8 },
      { name: 'audioPacked', type: 'vec4[2]', offset: 16, size: 32 },
      { name: 'midiPacked', type: 'vec4[4]', offset: 48, size: 64 },
      { name: 'timelineTime', type: 'float', offset: 112, size: 4 },
      { name: 'timelineDeltaTime', type: 'float', offset: 116, size: 4 },
    ],
  },
} as const;

/** f32 per particle (position vec4 + velocity vec4). */
export const FREE_PARTICLE_FLOATS = FREE_LAYOUT.particle.size / 4;
/** f32 in the Params uniform (`Float32Array(32)`). */
export const FREE_PARAMS_FLOATS = FREE_LAYOUT.params.size / 4;

const AUDIO_AT = 4;
const MIDI_AT = AUDIO_AT + FREE_LAYOUT.audioLength;
const TIMELINE_AT = MIDI_AT + FREE_LAYOUT.midiLength;

export interface FreeParamsInput {
  /** Seconds. */
  time: number;
  /** Seconds. */
  deltaTime: number;
  /** Pixels. */
  width: number;
  height: number;
  /** Up to 8 values; missing entries are 0 (stage 1: always 0). */
  audio?: ArrayLike<number>;
  /** Up to 16 values; missing entries are 0 (stage 1: always 0). */
  midi?: ArrayLike<number>;
  /** Main director clock (`timelineTime` / `timelineDeltaTime`); absent = time / deltaTime. */
  timeline?: TimelineClock | null;
}

/** Pack Params into `out` (length FREE_PARAMS_FLOATS): [time, dt, res.x, res.y, audio[8], midi[16], timelineTime, timelineDt]. */
export function writeFreeParams(out: Float32Array, p: FreeParamsInput): void {
  out[0] = p.time;
  out[1] = p.deltaTime;
  out[2] = p.width;
  out[3] = p.height;
  for (let i = 0; i < FREE_LAYOUT.audioLength; i++) out[AUDIO_AT + i] = p.audio?.[i] ?? 0;
  for (let i = 0; i < FREE_LAYOUT.midiLength; i++) out[MIDI_AT + i] = p.midi?.[i] ?? 0;
  const t = resolveTimelineUniforms({ time: p.time, dt: p.deltaTime }, p.timeline);
  out[TIMELINE_AT] = t.timelineTime;
  out[TIMELINE_AT + 1] = t.timelineDeltaTime;
}

/** Workgroups for a 1-D dispatch over `particleCount`. */
export function freeWorkgroupCount(particleCount: number): number {
  return Math.ceil(particleCount / FREE_LAYOUT.workgroupSize);
}
