/**
 * GPU layout of a VFX lane (pure; mirrored in WGSL by codegen.ts; layout.test.ts checks it).
 *
 * Particle storage is **AoS**, 80 bytes per particle (one storage binding, one load/store per
 * kernel; every kernel touches most fields anyway):
 *   position: vec4 (xyz world metres, w = age s)
 *   velocity: vec4 (xyz m/s, w = lifetime s)
 *   color:    vec4 (rgba, straight alpha)
 *   attrib:   vec4 (x = size m, y = seed 0..1; z / w = strip id / event sequence for lanes with
 *             strips, trails.ts, else reserved)
 *   user:     vec4 (spare, custom modules' `particle.user` aliases; G2a)
 */
import { VFX_PARAM_SLOTS } from './schema';

export const VFX_WORKGROUP = 64;
export const VFX_PARTICLE_BYTES = 80;

/** WGSL `Particle` members in order (AoS, 5 x vec4; codegen.ts COMMON). */
export const VFX_PARTICLE_FIELDS = ['position', 'velocity', 'color', 'attrib', 'user'] as const;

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

/**
 * VX3 probe buffer (probe.ts; only while a lane's value table is open): `stride: u32` + padding,
 * then PROBE_ROWS rows: the Particle, the lane frame + 1 of its last update and of its spawn (u32,
 * 0 = never), padding, then one f32 per `Value` module (update, then initialize; padded to 16 B).
 */
export const PROBE_ROWS = 32;
export const PROBE_HEADER_BYTES = 16;
export const PROBE_AT = {
  particle: 0,
  updated: VFX_PARTICLE_BYTES,
  spawned: VFX_PARTICLE_BYTES + 4,
  values: VFX_PARTICLE_BYTES + 16,
} as const;
export const probeRowBytes = (values: number): number =>
  PROBE_AT.values + Math.ceil(values / 4) * 16;
export const probeBytes = (values: number): number =>
  PROBE_HEADER_BYTES + PROBE_ROWS * probeRowBytes(values);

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

export const workgroups = (n: number): number => Math.ceil(n / VFX_WORKGROUP);
