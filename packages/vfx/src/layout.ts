/**
 * GPU layout of a VFX lane (pure; mirrored in WGSL by codegen.ts and in GLSL by the vfxUpdate
 * template, crates/shader-compiler/src/vfx_template.rs; layout.test.ts checks the mirror).
 *
 * Particle storage is **AoS**, 64 bytes per particle (one storage binding, one load/store per
 * kernel; every kernel touches most fields anyway):
 *   position: vec4 (xyz world metres, w = age s)
 *   velocity: vec4 (xyz m/s, w = lifetime s)
 *   color:    vec4 (rgba, straight alpha)
 *   attrib:   vec4 (x = size m, y = seed 0..1; z / w = strip id / event sequence for lanes with
 *             strips, trails.ts, else reserved)
 */
import { resolveTimelineUniforms, type TimelineClock } from '@render-riff/gpu-pass';
import { VFX_PARAM_SLOTS } from './schema';

export const VFX_WORKGROUP = 64;
export const VFX_PARTICLE_BYTES = 64;

/** The vfxUpdate template layout as `vfxTemplateLayout()` returns it (drift guard in tests). */
export const VFX_UPDATE_LAYOUT = {
  updateFragmentId: 'update',
  workgroupSize: VFX_WORKGROUP,
  bindGroup: 0,
  particlesBinding: 0,
  aliveBinding: 1,
  countersBinding: 2,
  paramsBinding: 3,
  aliveCounter: 0,
  midiLength: 16,
  particle: {
    size: VFX_PARTICLE_BYTES,
    fields: [
      { name: 'position', type: 'vec4', offset: 0, size: 16 },
      { name: 'velocity', type: 'vec4', offset: 16, size: 16 },
      { name: 'color', type: 'vec4', offset: 32, size: 16 },
      { name: 'attrib', type: 'vec4', offset: 48, size: 16 },
    ],
  },
  params: {
    size: 96,
    fields: [
      { name: 'time', type: 'float', offset: 0, size: 4 },
      { name: 'deltaTime', type: 'float', offset: 4, size: 4 },
      { name: 'throttle', type: 'float', offset: 8, size: 4 },
      { name: 'laneSeed', type: 'float', offset: 12, size: 4 },
      { name: 'midiPacked', type: 'vec4[4]', offset: 16, size: 64 },
      { name: 'timelineTime', type: 'float', offset: 80, size: 4 },
      { name: 'timelineDeltaTime', type: 'float', offset: 84, size: 4 },
    ],
  },
} as const;

/** `counters` u32 slots (WGSL `struct Counters`, atomics). [0] must stay the alive count. */
export const COUNTER = {
  alive: 0,
  dead: 1,
  aliveNext: 2,
  spawnBudget: 3,
  spawned: 4,
  requested: 5,
  /** R416: particles the post kernel killed for being non-finite / beyond the bound (cumulative). */
  reseeded: 6,
} as const;
export const COUNTERS_BYTES = 32;

/** Indirect args buffer (u32), byte offsets. */
export const ARGS = {
  /** dispatchWorkgroupsIndirect over the alive count (update + post kernels). */
  update: 0,
  /** dispatchWorkgroupsIndirect over the spawn budget. */
  spawn: 12,
  /** drawIndirect: vertexCount, instanceCount (= alive), firstVertex, firstInstance. */
  draw: 24,
  /** dispatchWorkgroupsIndirect over last frame's GPU events (trails.ts; written by evPrepare). */
  consume: 48,
} as const;
export const ARGS_BYTES = 64;

/** `struct Lane` (uniform) used by the WGSL kernels and the output shader. */
export const LANE_UNIFORM_BYTES = 32 + VFX_PARAM_SLOTS * 4;
/** `reset` (R416 `particles.reset`): the post kernel kills every alive particle this step. */
export const LANE_FLAG = { hasDepth: 1, hasConfidence: 2, hasMask: 4, reset: 8 } as const;
/** R416: a lane particle with |position.xyz| >= 2^20 m on any axis is killed (re-spawned). */
export const LANE_RESEED_BOUND_EXP = 20;

export interface LaneUniform {
  time: number;
  dt: number;
  throttle: number;
  capacity: number;
  spawnRequest: number;
  frame: number;
  vertsPerParticle: number;
  flags: number;
  params: Float32Array;
}

export function writeLaneUniform(out: ArrayBuffer, u: LaneUniform): void {
  const f = new Float32Array(out);
  const i = new Uint32Array(out);
  f[0] = u.time;
  f[1] = u.dt;
  f[2] = u.throttle;
  i[3] = u.capacity >>> 0;
  i[4] = u.spawnRequest >>> 0;
  i[5] = u.frame >>> 0;
  i[6] = u.vertsPerParticle >>> 0;
  i[7] = u.flags >>> 0;
  f.set(u.params.subarray(0, VFX_PARAM_SLOTS), 8);
}

/** The vfxUpdate template's `Params` (std140, 96 bytes) as Float32Array(24). */
export function writeUpdateParams(
  out: Float32Array,
  p: {
    time: number;
    dt: number;
    throttle: number;
    laneSeed: number;
    midi?: ArrayLike<number>;
    /** Main director clock for this step (resolved by the caller); absent = time / dt. */
    timeline?: TimelineClock | null;
    /** Step `index` of `count` in the frame (splits the timeline dt); absent = whole frame. */
    timelineStep?: { index: number; count: number };
  },
): void {
  out[0] = p.time;
  out[1] = p.dt;
  out[2] = p.throttle;
  out[3] = p.laneSeed;
  for (let k = 0; k < 16; k++) out[4 + k] = p.midi?.[k] ?? 0;
  const t = resolveTimelineUniforms({ time: p.time, dt: p.dt }, p.timeline, p.timelineStep);
  out[20] = t.timelineTime;
  out[21] = t.timelineDeltaTime;
}

export const workgroups = (n: number): number => Math.ceil(n / VFX_WORKGROUP);
