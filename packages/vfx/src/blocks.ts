/**
 * VFX block registry (decision 0008): each block is a WGSL function with declared, typed ports
 * and params, belonging to one stage (spawn -> initialize -> update -> output). Pure data; the
 * effect graph (schema.ts) references blocks by `id`, codegen.ts splices their WGSL into the
 * lane kernels.
 *
 * WGSL calling convention (codegen relies on it):
 *   fn blk_<Id>(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, <inputs...>, <params...>) -> R
 * - inputs in `inputs` order, then params in `params` order (all params are passed as f32;
 *   int / bool / enum are converted inside the block: bool 0/1, enum = option index). A param
 *   named like an input is that input's unconnected value and is not passed a second time.
 * - R is `Out_<Id>` when the block has outputs (spawn blocks also carry `ok: bool`: false =
 *   rejected sample, no slot is consumed), `bool` for `kills` blocks (false = particle dies),
 *   otherwise nothing.
 * - Available in every kernel: `cam: Camera`, `lane: Lane`, `ctxRand(ctx) -> f32` (0..1).
 *   Spawn / initialize blocks may read the capture textures (`depthTex`, `confTex`, `maskTex`,
 *   `rgbTex`, `rgbSampler`).
 */

import type { SharedBufferExpect } from '@render-riff/gpu-pass';
import { BUILTIN_EFFECT_BLOCKS } from './effects';
import { EMISSIVE_PARAM } from './emissive';

export type VfxStage = 'spawn' | 'initialize' | 'update' | 'output';
export const VFX_STAGES: readonly VfxStage[] = ['spawn', 'initialize', 'update', 'output'];

export type PortType = 'float' | 'vec2' | 'vec3' | 'vec4' | 'bool';

export const WGSL_TYPE: Record<PortType, string> = {
  float: 'f32',
  vec2: 'vec2f',
  vec3: 'vec3f',
  vec4: 'vec4f',
  bool: 'bool',
};

export interface InputPort {
  name: string;
  type: PortType;
  /**
   * Unconnected input: a param of the same name feeds it if the block declares one, else this
   * WGSL expression. `undefined` with no same-named param = the port must be connected.
   */
  fallback?: string;
}

export interface OutputPort {
  name: string;
  type: PortType;
}

interface ParamDefBase {
  name: string;
  /**
   * Baked into the generated WGSL / pipeline (e.g. the blend state): changing it needs a lane
   * rebuild, so it is not exposed as a live lane param (lane-params.ts), only in the effect data.
   */
  codegen?: true;
}

export type ParamDef = ParamDefBase &
  (
    | { type: 'float'; default: number; min?: number; max?: number }
    | { type: 'int'; default: number; min?: number; max?: number }
    | { type: 'bool'; default: boolean }
    | { type: 'enum'; default: string; options: readonly string[] }
  );

/**
 * A shared GPU buffer a block binds (T308): the contract it expects (@render-riff/gpu-pass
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
  inputs: readonly InputPort[];
  outputs: readonly OutputPort[];
  params: readonly ParamDef[];
  /** Spawn: may reject the sample (`Out_<Id>.ok`). */
  rejects?: true;
  /** Update: returns false to kill the particle. */
  kills?: true;
  /**
   * Needs the GPU-event / strip extension (trails.ts, trails-codegen.ts): the kernels get the
   * extra bind group and its declarations (`evW`, `stripState`, `TRAIL_*`), the lane gets
   * `TrailsGpu`.
   */
  ext?: 'trails';
  /** WGSL function source (`blk_<id>`), plus any `Out_<id>` struct it returns. */
  wgsl: string;
  /** Shared buffers bound in `@group(1)` of the block's kernel (blocks-field.ts). */
  shared?: readonly BlockSharedBinding[];
  /** WGSL emitted once per kernel per `key` (structs / helpers several blocks share). */
  preludes?: readonly { key: string; wgsl: string }[];
}

const SPAWN_FROM_DEPTH: BlockDef = {
  id: 'SpawnFromDepth',
  stage: 'spawn',
  doc:
    'Samples the capture depth at grid or random uvs, filters by confidence / person mask, ' +
    'and unprojects with the Camera block (Rcam4 math, same as the stage-3 view). Writes position.',
  inputs: [],
  outputs: [
    { name: 'position', type: 'vec3' },
    { name: 'uv', type: 'vec2' },
    { name: 'depth', type: 'float' },
    { name: 'person', type: 'bool' },
  ],
  params: [
    { name: 'sampling', type: 'enum', default: 'grid', options: ['grid', 'random'] },
    { name: 'trigger', type: 'enum', default: 'captureBurst', options: ['captureBurst', 'rate'] },
    /** trigger = rate: particles per second at Throttle 1. */
    { name: 'rate', type: 'float', default: 10000, min: 0, max: 10_000_000 },
    /** trigger = captureBurst: particles per capture refresh at Throttle 1 (0 = gridCols x gridRows). */
    { name: 'burstCount', type: 'int', default: 0, min: 0, max: 4_194_240 },
    { name: 'gridCols', type: 'int', default: 320, min: 1, max: 4096 },
    { name: 'gridRows', type: 'int', default: 240, min: 1, max: 4096 },
    /** ARKit confidence 0 low, 1 medium, 2 high; samples below are rejected. */
    { name: 'minConfidence', type: 'int', default: 1, min: 0, max: 2 },
    { name: 'includeHuman', type: 'bool', default: true },
    { name: 'includeNonHuman', type: 'bool', default: false },
  ],
  rejects: true,
  wgsl: /* wgsl */ `
struct Out_SpawnFromDepth { ok: bool, position: vec3f, uv: vec2f, depth: f32, person: bool };
fn blk_SpawnFromDepth(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, sampling: f32,
    trigger: f32, rate: f32, burstCount: f32, gridCols: f32, gridRows: f32, minConfidence: f32,
    includeHuman: f32, includeNonHuman: f32) -> Out_SpawnFromDepth {
  var o: Out_SpawnFromDepth;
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
  doc: 'Lifetime uniformly random in [min, max] seconds.',
  inputs: [],
  outputs: [],
  params: [
    { name: 'min', type: 'float', default: 0.5, min: 0, max: 600 },
    { name: 'max', type: 'float', default: 1, min: 0, max: 600 },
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
  doc: 'Particle size (metres, quad edge).',
  inputs: [{ name: 'size', type: 'float' }],
  outputs: [],
  params: [{ name: 'size', type: 'float', default: 0.01, min: 0, max: 10 }],
  wgsl: /* wgsl */ `
fn blk_SetSize(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, size: f32) {
  (*pt).attrib.x = size;
}
`,
};

const SET_COLOR_FROM_CAPTURE: BlockDef = {
  id: 'SetColorFromCapture',
  stage: 'initialize',
  doc: 'Colour = capture RGB at the sample uv (sensor uv, same as depth) x gain; alpha param.',
  inputs: [{ name: 'uv', type: 'vec2' }],
  outputs: [],
  params: [
    { name: 'gain', type: 'float', default: 1, min: 0, max: 16 },
    { name: 'alpha', type: 'float', default: 1, min: 0, max: 1 },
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
  inputs: [],
  outputs: [],
  params: [
    { name: 'r', type: 'float', default: 1, min: 0, max: 16 },
    { name: 'g', type: 'float', default: 1, min: 0, max: 16 },
    { name: 'b', type: 'float', default: 1, min: 0, max: 16 },
    { name: 'a', type: 'float', default: 1, min: 0, max: 1 },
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
  doc: 'Velocity = random direction x speed (m/s).',
  inputs: [],
  outputs: [],
  params: [{ name: 'speed', type: 'float', default: 0.1, min: 0, max: 100 }],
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
  inputs: [],
  outputs: [],
  params: [{ name: 'coefficient', type: 'float', default: 1, min: 0, max: 1000 }],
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
  inputs: [],
  outputs: [],
  params: [
    { name: 'strength', type: 'float', default: 1, min: 0, max: 1000 },
    { name: 'frequency', type: 'float', default: 2, min: 0, max: 1000 },
    { name: 'speed', type: 'float', default: 0.5, min: 0, max: 100 },
    { name: 'octaves', type: 'int', default: 1, min: 1, max: 8 },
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

const AGE_AND_KILL: BlockDef = {
  id: 'AgeAndKill',
  stage: 'update',
  doc: 'age += dt; the particle dies (slot returns to the dead list) when age >= lifetime.',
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

/** Outputs carry no WGSL function: codegen emits the vertex/fragment shader for them. */
const OUTPUT_POINT: BlockDef = {
  id: 'OutputPoint',
  stage: 'output',
  doc: 'One 1-px point per particle (point-list), colour premultiplied, alpha blend.',
  inputs: [],
  outputs: [],
  params: [EMISSIVE_PARAM],
  wgsl: '',
};

const OUTPUT_QUAD: BlockDef = {
  id: 'OutputQuad',
  stage: 'output',
  doc: 'Camera-facing quad per particle, edge = attrib.x (size) x sizeScale metres; alpha (depth write) or additive.',
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'blend',
      type: 'enum',
      default: 'alpha',
      options: ['alpha', 'additive'],
      codegen: true,
    },
    { name: 'sizeScale', type: 'float', default: 1, min: 0, max: 100 },
    EMISSIVE_PARAM,
  ],
  wgsl: '',
};

export const BLOCKS: ReadonlyMap<string, BlockDef> = new Map(
  [
    SPAWN_FROM_DEPTH,
    SET_LIFETIME,
    SET_SIZE,
    SET_COLOR_FROM_CAPTURE,
    SET_COLOR,
    SET_VELOCITY_RANDOM,
    DRAG,
    TURBULENCE,
    AGE_AND_KILL,
    OUTPUT_POINT,
    OUTPUT_QUAD,
    ...BUILTIN_EFFECT_BLOCKS,
  ].map((b) => [b.id, b]),
);
