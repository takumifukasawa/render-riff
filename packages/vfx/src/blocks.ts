/**
 * VFX module registry (decisions 0008, 0043 #2 / #3): each built-in module is a WGSL function with
 * declared attribute reads / writes and params, belonging to one stage of the stack
 * (emitter -> initialize -> update -> render). Pure data; the effect stack (schema.ts) references
 * modules by `id`, codegen.ts splices their WGSL into the lane kernels.
 *
 * Attributes (0043 #3): `particle.<member>` is stored in the pool (`Particle`, layout.ts);
 * `local.<name>` lives only inside one kernel (initialize = the spawn kernel, update = the post
 * kernel) and is passed from an earlier module of the same stack to a later one. Every module
 * declares `reads` / `writes`; `blocks.test.ts` checks them against the WGSL bodies.
 *
 * WGSL calling convention (codegen relies on it):
 *   fn blk_<Id>(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, <locals read...>, <params...>) -> R
 * - locals read in `inputs` order, then params in `params` order (all params are passed as f32;
 *   int / bool / enum are converted inside the module: bool 0/1, enum = option index).
 * - R is `Out_<Id>` when the module writes locals (`outputs`; modules that reject also carry
 *   `ok: bool`: false = rejected sample, no slot is consumed), `bool` for `kills` modules
 *   (false = particle dies), otherwise nothing.
 * - Available in every kernel: `cam: Camera`, `lane: Lane`, `ctxRand(ctx) -> f32` (0..1).
 *   Initialize modules may read the capture textures (`depthTex`, `confTex`, `maskTex`,
 *   `rgbTex`, `rgbSampler`).
 * - `Value` (VX1) is not in `BLOCKS`: its BlockDef is made per stack entry (blocks-value.ts).
 * - Emitter modules run on the CPU (lanes.ts) and have no WGSL; render modules have no function
 *   either: codegen emits the vertex / fragment shader for them.
 */

import type { SharedBufferExpect } from '@render-riff/gpu-pass';
import type { ColorChannel } from '@render-riff/params';
import type { CustomCall } from './custom-module';
import { BUILTIN_EFFECT_BLOCKS } from './effects';
import { FREE_BLOCKS } from './blocks-free';
import { EMISSIVE_PARAM } from './emissive';

export type VfxStage = 'emitter' | 'initialize' | 'update' | 'render';
export const VFX_STAGES: readonly VfxStage[] = ['emitter', 'initialize', 'update', 'render'];

/** Members of the stored `Particle` (layout.ts) a module may name as `particle.<member>`. */
export const PARTICLE_MEMBERS = ['position', 'velocity', 'color', 'attrib', 'user'] as const;
export type ParticleMember = (typeof PARTICLE_MEMBERS)[number];
/**
 * `particle.user` (the spare vec4 of 0043 #3, G0c aliases): G2a added the member to the kernel's
 * `Particle` (80 B), so modules may read / write it.
 */
export const PARTICLE_USER_IN_KERNEL = true;
export type AttributeName = `particle.${ParticleMember}` | `local.${string}`;

export type PortType = 'float' | 'vec2' | 'vec3' | 'vec4' | 'bool';

export const WGSL_TYPE: Record<PortType, string> = {
  float: 'f32',
  vec2: 'vec2f',
  vec3: 'vec3f',
  vec4: 'vec4f',
  bool: 'bool',
};

/** A `local.<name>` the module reads (passed as an argument). */
export interface InputPort {
  name: string;
  type: PortType;
  /** WGSL expression used when no earlier module writes the local; undefined = required. */
  fallback?: string;
}

/** A `local.<name>` the module writes (a field of its `Out_<Id>` result). */
export interface OutputPort {
  name: string;
  type: PortType;
  /** The field in `Out_<Id>`; default `name` (VX1: `Value` names its output after its stack id). */
  field?: string;
}

interface ParamDefBase {
  name: string;
  /** What the param does (shown by `vfx.blocks`, 0043 #12). */
  doc: string;
  /** Display unit (`m`, `s`, `1/s`, `m/s`, `x`, ...); omitted for unitless values. */
  unit?: string;
  /**
   * Baked into the generated WGSL / pipeline (e.g. the blend state): changing it needs a lane
   * rebuild, so it is not exposed as a live lane param (lane-params.ts), only in the effect data.
   */
  codegen?: true;
}

/** Constraints are machine-readable: `min` / `max` (inclusive), `int` = integer, `options`. */
export type ParamDef = ParamDefBase &
  (
    | { type: 'float'; default: number; min?: number; max?: number; color?: ColorChannel }
    | { type: 'int'; default: number; min?: number; max?: number }
    | { type: 'bool'; default: boolean }
    | { type: 'enum'; default: string; options: readonly string[] }
  );

/**
 * A shared GPU buffer a module binds (T308): the contract it expects (@render-riff/gpu-pass
 * SharedResourceRegistry, checked when the lane registers) + how codegen declares it
 * (`@group(1)`, one binding per distinct resource per kernel: `var<uniform> <variable>: <wgslType>`
 * or `var<storage, read_write> <variable>: <wgslType>`).
 */
export interface BlockSharedBinding extends SharedBufferExpect {
  variable: string;
  wgslType: string;
}

export interface BlockDef {
  id: string;
  stage: VfxStage;
  doc: string;
  /** Attributes the module reads (particle.* members, local.* = `inputs`). */
  reads: readonly AttributeName[];
  /** Attributes the module writes (particle.* members, local.* = `outputs`). */
  writes: readonly AttributeName[];
  inputs: readonly InputPort[];
  outputs: readonly OutputPort[];
  params: readonly ParamDef[];
  /** Initialize: may reject the sample (`Out_<Id>.ok`). */
  rejects?: true;
  /** Initialize: a spawn position source; the first initialize module must be one (0043 #2). */
  positionSource?: true;
  /** Update: returns false to kill the particle. */
  kills?: true;
  /**
   * G2c: a position source that seeds one slot (`blk_<id>(pt, ctx, slot, ...)`): the spawn kernel
   * takes the dead slot before the initialize stack, and R416 / `particles.reset` re-seed a
   * particle in place with it (no kill, no free slot in between), so an effect with it needs no
   * kill module. No initialize module of the effect may reject samples.
   */
  seedsSlot?: true;
  /** G2c: the position source reads no capture texture: the lane spawns without a live capture. */
  noCapture?: true;
  /**
   * Needs the GPU-event / strip extension (trails.ts, trails-codegen.ts): the kernels get the
   * extra bind group and its declarations (`evW`, `stripState`, `TRAIL_*`), the lane gets
   * `TrailsGpu`.
   */
  ext?: 'trails';
  /** WGSL function source (`blk_<id>`), plus any `Out_<id>` struct it returns. */
  wgsl: string;
  /** Shared buffers bound in `@group(1)` of the module's kernel (blocks-field.ts). */
  shared?: readonly BlockSharedBinding[];
  /** WGSL emitted once per kernel per `key` (structs / helpers several modules share). */
  preludes?: readonly { key: string; wgsl: string }[];
  /** G2a: a custom GLSL module (custom-module.ts); `wgsl` holds its compiled functions. */
  custom?: CustomCall;
}

/** Emitter (CPU): how many particles to request per frame (lanes.ts `frameLaneController`). */
const SPAWN_RATE: BlockDef = {
  id: 'SpawnRate',
  stage: 'emitter',
  doc:
    'Spawn request per frame: `rate` particles per second x Throttle^2, or a burst per capture ' +
    'refresh (burstCount, 0 = gridCols x gridRows of the position source). No shader.',
  reads: [],
  writes: [],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'trigger',
      doc: 'rate = continuous; captureBurst = one burst per new depth frame.',
      type: 'enum',
      default: 'captureBurst',
      options: ['captureBurst', 'rate'],
    },
    {
      name: 'rate',
      doc: 'trigger = rate: particles per second at Throttle 1.',
      unit: '1/s',
      type: 'float',
      default: 10000,
      min: 0,
      max: 10_000_000,
    },
    {
      name: 'burstCount',
      doc: 'trigger = captureBurst: particles per capture refresh at Throttle 1 (0 = the position source grid, gridCols x gridRows).',
      type: 'int',
      default: 0,
      min: 0,
      max: 4_194_240,
    },
  ],
  wgsl: '',
};

/** The emitter params that SpawnFromDepth (schema v1) carried; v1 conversion moves them. */
export const V1_SPAWN_EMITTER_PARAMS: readonly string[] = SPAWN_RATE.params.map((p) => p.name);

const POSITION_FROM_DEPTH: BlockDef = {
  id: 'PositionFromDepth',
  stage: 'initialize',
  doc:
    'Spawn position source: samples the capture depth at grid or random uvs, filters by ' +
    'confidence / person mask, and unprojects with the Camera block (Rcam4 math, same as the ' +
    'stage-3 view). Rejected samples consume no slot. Writes local.uv / depth / person.',
  reads: [],
  writes: ['particle.position', 'local.position', 'local.uv', 'local.depth', 'local.person'],
  inputs: [],
  outputs: [
    { name: 'position', type: 'vec3' },
    { name: 'uv', type: 'vec2' },
    { name: 'depth', type: 'float' },
    { name: 'person', type: 'bool' },
  ],
  params: [
    {
      name: 'sampling',
      doc: 'grid = spread the spawned threads over the grid; random = random uvs.',
      type: 'enum',
      default: 'grid',
      options: ['grid', 'random'],
    },
    {
      name: 'gridCols',
      doc: 'Grid columns (sampling = grid; also the default burst size with gridRows).',
      type: 'int',
      default: 320,
      min: 1,
      max: 4096,
    },
    {
      name: 'gridRows',
      doc: 'Grid rows (sampling = grid).',
      type: 'int',
      default: 240,
      min: 1,
      max: 4096,
    },
    {
      name: 'minConfidence',
      doc: 'ARKit confidence 0 low, 1 medium, 2 high; samples below are rejected.',
      type: 'int',
      default: 1,
      min: 0,
      max: 2,
    },
    {
      name: 'includeHuman',
      doc: 'Keep samples on the person mask.',
      type: 'bool',
      default: true,
    },
    {
      name: 'includeNonHuman',
      doc: 'Keep samples off the person mask.',
      type: 'bool',
      default: false,
    },
  ],
  rejects: true,
  positionSource: true,
  wgsl: /* wgsl */ `
struct Out_PositionFromDepth { ok: bool, position: vec3f, uv: vec2f, depth: f32, person: bool };
fn blk_PositionFromDepth(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, sampling: f32,
    gridCols: f32, gridRows: f32, minConfidence: f32,
    includeHuman: f32, includeNonHuman: f32) -> Out_PositionFromDepth {
  var o: Out_PositionFromDepth;
  o.ok = false;
  if ((lane.flags & LANE_HAS_DEPTH) == 0u || cam.misc.z < 0.5) { return o; }
  var uv: vec2f;
  if (sampling < 0.5) {
    let cols = max(1u, u32(gridCols));
    let rows = max(1u, u32(gridRows));
    let total = cols * rows;
    let n = max(1u, (*ctx).count);
    // Spread the n threads evenly over the grid (n < total when Throttle < 1 or capped).
    let cell = min(total - 1u, u32((f32((*ctx).index) + 0.5) * f32(total) / f32(n)));
    uv = (vec2f(f32(cell % cols), f32(cell / cols)) + 0.5) / vec2f(f32(cols), f32(rows));
  } else {
    uv = vec2f(ctxRand(ctx), ctxRand(ctx));
  }
  let dDims = vec2f(textureDimensions(depthTex));
  let d = textureLoad(depthTex, vec2i(clamp(uv * dDims, vec2f(0.0), dDims - 1.0)), 0).r;
  var conf = 2u;
  if ((lane.flags & LANE_HAS_CONFIDENCE) != 0u) {
    let cDims = vec2f(textureDimensions(confTex));
    // r8unorm holding the raw level (0..2) / 255
    conf = u32(round(textureLoad(confTex, vec2i(clamp(uv * cDims, vec2f(0.0), cDims - 1.0)), 0).r * 255.0));
  }
  var person = false;
  if ((lane.flags & LANE_HAS_MASK) != 0u) {
    let mDims = vec2f(textureDimensions(maskTex));
    person = textureLoad(maskTex, vec2i(clamp(uv * mDims, vec2f(0.0), mDims - 1.0)), 0).r > 0.5;
  }
  if (!vfxPassesFilter(d, conf, person, u32(minConfidence), includeHuman > 0.5, includeNonHuman > 0.5)) {
    return o;
  }
  // Rcam4 unprojection (docs/architecture.md, Stage-3 camera): uv top-left, view looks down -Z.
  let s = (uv - 0.5) * 2.0;
  let p = s * cam.captureInvProj.xy + cam.captureInvProj.zw;
  let world = cam.captureCameraToWorld * vec4f(p * d, -d, 1.0);
  (*pt).position = vec4f(world.xyz, 0.0);
  o.ok = true;
  o.position = world.xyz;
  o.uv = uv;
  o.depth = d;
  o.person = person;
  return o;
}
`,
};

const SET_LIFETIME: BlockDef = {
  id: 'SetLifetime',
  stage: 'initialize',
  doc: 'Lifetime (velocity.w) uniformly random in [min, max] seconds.',
  reads: [],
  writes: ['particle.velocity'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'min',
      doc: 'Shortest lifetime.',
      unit: 's',
      type: 'float',
      default: 0.5,
      min: 0,
      max: 600,
    },
    {
      name: 'max',
      doc: 'Longest lifetime.',
      unit: 's',
      type: 'float',
      default: 1,
      min: 0,
      max: 600,
    },
  ],
  wgsl: /* wgsl */ `
fn blk_SetLifetime(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, lo: f32, hi: f32) {
  (*pt).velocity.w = mix(lo, hi, ctxRand(ctx));
}
`,
};

const SET_SIZE: BlockDef = {
  id: 'SetSize',
  stage: 'initialize',
  doc: 'Particle size (attrib.x, metres, quad edge).',
  reads: [],
  writes: ['particle.attrib'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'size',
      doc: 'Quad edge / mesh scale.',
      unit: 'm',
      type: 'float',
      default: 0.01,
      min: 0,
      max: 10,
    },
  ],
  wgsl: /* wgsl */ `
fn blk_SetSize(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, size: f32) {
  (*pt).attrib.x = size;
}
`,
};

const SET_COLOR_FROM_CAPTURE: BlockDef = {
  id: 'SetColorFromCapture',
  stage: 'initialize',
  doc: 'Colour = capture RGB at local.uv (sensor uv, same as depth) x gain; alpha param.',
  reads: ['local.uv'],
  writes: ['particle.color'],
  inputs: [{ name: 'uv', type: 'vec2' }],
  outputs: [],
  params: [
    { name: 'gain', doc: 'RGB multiplier.', unit: 'x', type: 'float', default: 1, min: 0, max: 16 },
    { name: 'alpha', doc: 'Colour alpha.', type: 'float', default: 1, min: 0, max: 1 },
  ],
  wgsl: /* wgsl */ `
fn blk_SetColorFromCapture(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, uv: vec2f,
    gain: f32, alpha: f32) {
  let c = textureSampleLevel(rgbTex, rgbSampler, uv, 0.0).rgb * gain;
  (*pt).color = vec4f(c, alpha);
}
`,
};

const SET_COLOR: BlockDef = {
  id: 'SetColor',
  stage: 'initialize',
  doc: 'Constant colour.',
  reads: [],
  writes: ['particle.color'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'r',
      doc: 'Red (linear, HDR above 1).',
      type: 'float',
      default: 1,
      min: 0,
      max: 16,
      color: { name: 'rgb', channel: 'r' },
    },
    {
      name: 'g',
      doc: 'Green (linear, HDR above 1).',
      type: 'float',
      default: 1,
      min: 0,
      max: 16,
      color: { name: 'rgb', channel: 'g' },
    },
    {
      name: 'b',
      doc: 'Blue (linear, HDR above 1).',
      type: 'float',
      default: 1,
      min: 0,
      max: 16,
      color: { name: 'rgb', channel: 'b' },
    },
    { name: 'a', doc: 'Alpha.', type: 'float', default: 1, min: 0, max: 1 },
  ],
  wgsl: /* wgsl */ `
fn blk_SetColor(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, r: f32, g: f32, b: f32, a: f32) {
  (*pt).color = vec4f(r, g, b, a);
}
`,
};

const SET_VELOCITY_RANDOM: BlockDef = {
  id: 'SetVelocityRandom',
  stage: 'initialize',
  doc: 'Velocity = random direction x speed (keeps the lifetime in velocity.w).',
  reads: ['particle.velocity'],
  writes: ['particle.velocity'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'speed',
      doc: 'Initial speed.',
      unit: 'm/s',
      type: 'float',
      default: 0.1,
      min: 0,
      max: 100,
    },
  ],
  wgsl: /* wgsl */ `
fn blk_SetVelocityRandom(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, speed: f32) {
  let z = ctxRand(ctx) * 2.0 - 1.0;
  let a = ctxRand(ctx) * 6.2831853;
  let r = sqrt(max(0.0, 1.0 - z * z));
  (*pt).velocity = vec4f(vec3f(r * cos(a), r * sin(a), z) * speed, (*pt).velocity.w);
}
`,
};

const DRAG: BlockDef = {
  id: 'Drag',
  stage: 'update',
  doc: 'v *= exp(-coefficient * dt).',
  reads: ['particle.velocity'],
  writes: ['particle.velocity'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'coefficient',
      doc: 'Drag rate.',
      unit: '1/s',
      type: 'float',
      default: 1,
      min: 0,
      max: 1000,
    },
  ],
  wgsl: /* wgsl */ `
fn blk_Drag(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, coefficient: f32) {
  let k = exp(-coefficient * lane.dt);
  (*pt).velocity = vec4f((*pt).velocity.xyz * k, (*pt).velocity.w);
}
`,
};

const TURBULENCE: BlockDef = {
  id: 'Turbulence',
  stage: 'update',
  doc:
    'Curl of a value-noise vector field: v += curl(noise(p * frequency + t * speed)) * strength * dt. ' +
    'octaves > 1 sums octaves of doubling frequency and halving amplitude (normalised, so strength ' +
    'keeps its meaning).',
  reads: ['particle.position', 'particle.velocity'],
  writes: ['particle.velocity'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'strength',
      doc: 'Acceleration scale.',
      unit: 'm/s^2',
      type: 'float',
      default: 1,
      min: 0,
      max: 1000,
    },
    {
      name: 'frequency',
      doc: 'Noise frequency.',
      unit: '1/m',
      type: 'float',
      default: 2,
      min: 0,
      max: 1000,
    },
    {
      name: 'speed',
      doc: 'Noise scroll speed (noise units per second).',
      unit: '1/s',
      type: 'float',
      default: 0.5,
      min: 0,
      max: 100,
    },
    {
      name: 'octaves',
      doc: 'Noise octaves (doubling frequency, halving amplitude).',
      type: 'int',
      default: 1,
      min: 1,
      max: 8,
    },
  ],
  wgsl: /* wgsl */ `
// Hash from Inigo Quilez's value-noise shaders (MIT, see THIRD_PARTY_NOTICES.md).
fn vfxHash3(p: vec3f) -> f32 {
  let q = fract(p * 0.3183099 + vec3f(0.1, 0.2, 0.3)) * 17.0;
  return fract(q.x * q.y * q.z * (q.x + q.y + q.z));
}
fn vfxValueNoise(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let n000 = vfxHash3(i);
  let n100 = vfxHash3(i + vec3f(1.0, 0.0, 0.0));
  let n010 = vfxHash3(i + vec3f(0.0, 1.0, 0.0));
  let n110 = vfxHash3(i + vec3f(1.0, 1.0, 0.0));
  let n001 = vfxHash3(i + vec3f(0.0, 0.0, 1.0));
  let n101 = vfxHash3(i + vec3f(1.0, 0.0, 1.0));
  let n011 = vfxHash3(i + vec3f(0.0, 1.0, 1.0));
  let n111 = vfxHash3(i + vec3f(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
             mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z) * 2.0 - 1.0;
}
fn vfxNoiseField(p: vec3f) -> vec3f {
  return vec3f(vfxValueNoise(p), vfxValueNoise(p + vec3f(31.4, 17.2, 5.9)),
               vfxValueNoise(p + vec3f(-12.7, 43.1, 27.3)));
}
fn vfxCurl(p: vec3f) -> vec3f {
  let e = 0.1;
  let dx = vec3f(e, 0.0, 0.0);
  let dy = vec3f(0.0, e, 0.0);
  let dz = vec3f(0.0, 0.0, e);
  let px = vfxNoiseField(p + dx) - vfxNoiseField(p - dx);
  let py = vfxNoiseField(p + dy) - vfxNoiseField(p - dy);
  let pz = vfxNoiseField(p + dz) - vfxNoiseField(p - dz);
  return vec3f(py.z - pz.y, pz.x - px.z, px.y - py.x) / (2.0 * e);
}
fn blk_Turbulence(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, strength: f32,
    frequency: f32, speed: f32, octaves: f32) {
  let n = u32(clamp(octaves, 1.0, 8.0));
  var sum = vec3f(0.0);
  var amp = 1.0;
  var norm = 0.0;
  var freq = frequency;
  for (var o = 0u; o < n; o++) {
    sum += vfxCurl((*pt).position.xyz * freq + vec3f(lane.time * speed)) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.0;
  }
  let dv = (sum / norm) * strength * lane.dt;
  (*pt).velocity = vec4f((*pt).velocity.xyz + dv, (*pt).velocity.w);
}
`,
};

const accel = (axis: 'X' | 'Y' | 'Z'): ParamDef => ({
  name: `accel${axis}`,
  doc: `Constant acceleration, ${axis.toLowerCase()} component.`,
  unit: 'm/s^2',
  type: 'float',
  default: 0,
  min: -1000,
  max: 1000,
});

/**
 * G2a: a constant acceleration (`v += a * dt`), what the built-in effects' GLSL `update()` returned
 * before custom modules. Position integration (`p += v * dt`) is not a module: the post kernel does
 * it before the R416 check, where the removed update kernel did (codegen.ts postKernel).
 */
const ACCELERATE: BlockDef = {
  id: 'Accelerate',
  stage: 'update',
  doc: 'velocity += acceleration * dt (a constant acceleration, m/s^2).',
  reads: ['particle.velocity'],
  writes: ['particle.velocity'],
  inputs: [],
  outputs: [],
  params: [accel('X'), accel('Y'), accel('Z')],
  wgsl: /* wgsl */ `
fn blk_Accelerate(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, ax: f32, ay: f32, az: f32) {
  (*pt).velocity = vec4f((*pt).velocity.xyz + vec3f(ax, ay, az) * lane.dt, (*pt).velocity.w);
}
`,
};

const AGE_AND_KILL: BlockDef = {
  id: 'AgeAndKill',
  stage: 'update',
  doc: 'age += dt; the particle dies (slot returns to the dead list) when age >= lifetime.',
  reads: ['particle.position', 'particle.velocity'],
  writes: ['particle.position'],
  inputs: [],
  outputs: [],
  params: [],
  kills: true,
  wgsl: /* wgsl */ `
fn blk_AgeAndKill(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>) -> bool {
  let age = (*pt).position.w + lane.dt;
  (*pt).position.w = age;
  return age < (*pt).velocity.w;
}
`,
};

/** Render modules carry no WGSL function: codegen emits the vertex/fragment shader for them. */
const OUTPUT_POINT: BlockDef = {
  id: 'OutputPoint',
  stage: 'render',
  doc: 'One 1-px point per particle (point-list), colour premultiplied, alpha blend.',
  reads: ['particle.position', 'particle.color'],
  writes: [],
  inputs: [],
  outputs: [],
  params: [EMISSIVE_PARAM],
  wgsl: '',
};

const OUTPUT_QUAD: BlockDef = {
  id: 'OutputQuad',
  stage: 'render',
  doc: 'Camera-facing quad per particle, edge = attrib.x (size) x sizeScale metres; alpha (depth write) or additive.',
  reads: ['particle.position', 'particle.color', 'particle.attrib'],
  writes: [],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'blend',
      doc: 'alpha = premultiplied alpha blend; additive = add (no depth write).',
      type: 'enum',
      default: 'alpha',
      options: ['alpha', 'additive'],
      codegen: true,
    },
    {
      name: 'sizeScale',
      doc: 'Multiplier on attrib.x (size).',
      unit: 'x',
      type: 'float',
      default: 1,
      min: 0,
      max: 100,
    },
    EMISSIVE_PARAM,
  ],
  wgsl: '',
};

export const BLOCKS: ReadonlyMap<string, BlockDef> = new Map(
  [
    SPAWN_RATE,
    POSITION_FROM_DEPTH,
    SET_LIFETIME,
    SET_SIZE,
    SET_COLOR_FROM_CAPTURE,
    SET_COLOR,
    SET_VELOCITY_RANDOM,
    DRAG,
    TURBULENCE,
    ACCELERATE,
    AGE_AND_KILL,
    OUTPUT_POINT,
    OUTPUT_QUAD,
    ...FREE_BLOCKS,
    ...BUILTIN_EFFECT_BLOCKS,
  ].map((b) => [b.id, b]),
);
