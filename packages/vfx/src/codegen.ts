/**
 * Effect stack -> WGSL for one lane (pure string generation, no GPU).
 *
 * Per frame a lane runs, in one compute pass (see docs/architecture.md, VFX):
 *   prepare  (1 thread)  budget = min(spawnRequest, dead); aliveNext = 0; indirect args
 *   post     (p += v * dt, where the removed GLSL update kernel integrated; then the update
 *            modules in stack order, incl. custom GLSL modules and AgeAndKill; indirect over alive)
 *            dead -> dead stack (atomicAdd), alive -> aliveNext (atomicAdd)
 *   spawn    (initialize modules, the position source first; indirect over budget)
 *            rejected samples return early; accepted pop the dead stack (atomicSub)
 *   finalize (1 thread)  alive = aliveNext; draw args instanceCount = alive
 * then the output draw (drawIndirect) reads the list just written. The alive lists ping-pong.
 */
import { CAMERA_WGSL } from '@render-riff/gpu-pass';
import { WGSL_TYPE, type BlockDef, type BlockSharedBinding } from './blocks';
import { customMarker } from './custom-module';
import { bindingArg } from './param-expr';
import { FREE_CORNERS_WGSL } from './free/render';
import { FREE_COLOR } from './free/world';
import { LANE_MODEL_WGSL } from './lane-model';
import { LANE_FLAG, LANE_RESEED_BOUND_EXP } from './layout';
import { probeColumns, probeDecl, probeWrite, type ProbeColumn } from './probe';
import { meshRenderShader, meshRenderShaderLit, meshVertexCount } from './mesh';
import {
  VFX_PARAM_SLOTS,
  positionSource,
  type ResolvedEffect,
  type ResolvedModule,
} from './schema';
import {
  hasTrails,
  killExt,
  postExtDecls,
  spawnExtDecls,
  trailsShaders,
  type TrailShaders,
} from './trails-codegen';

/** Bind group 0 binding numbers shared by every lane kernel (each kernel uses a subset). */
export const B = {
  cam: 0,
  lane: 1,
  particles: 2,
  counters: 3,
  dead: 4,
  aliveNext: 5,
  aliveCur: 6,
  args: 7,
  depth: 8,
  confidence: 9,
  mask: 10,
  rgb: 11,
  sampler: 12,
  /** The lane's world transform (render modules only, lane-model.ts). */
  model: 13,
  /** VX3: the value table's rows (post / spawn of a lane built with `probe`, probe.ts). */
  probe: 14,
} as const;

export type OutputKind = 'point' | 'quad' | 'mesh' | 'strip';
export type BlendKind = 'alpha' | 'additive';

/** A shared buffer bound by a kernel: `@group(SHARED_GROUP) @binding(binding)` (T308). */
export interface SharedSlot {
  binding: number;
  use: BlockSharedBinding;
}
/**
 * Extension resources of the post / spawn kernels (one scheme, T308i): everything beyond bind
 * group 0 lives in @group(EXT_GROUP) = 1, one bind group per kernel, with disjoint binding ranges:
 *   0..SHARED_BINDING_BASE-1  Trails (TB: evW, evR, stripState, ...; trails-codegen.ts)
 *   SHARED_BINDING_BASE..     shared buffers of the shared-buffer contract (sharedSlots order)
 * Each kernel stays within 8 storage buffers per stage (group 0 + group 1 together).
 */
export const EXT_GROUP = 1;
export const SHARED_GROUP = EXT_GROUP;
export const SHARED_BINDING_BASE = 8;

export interface LaneShaders {
  /** Shared buffers per kernel (empty = the kernel has only group 0). */
  shared: { post: SharedSlot[]; spawn: SharedSlot[] };
  prepare: string;
  post: string;
  spawn: string;
  finalize: string;
  render: string;
  /**
   * T414: the G-buffer variant of `render` for an opaque output (OutputMesh: lit voxels), drawn
   * in the opaque queue on a deferred host; null = the output draws forward only.
   */
  renderLit: string | null;
  /** GPU events + strips (trails.ts); null when the effect has no strip output. */
  trails: TrailShaders | null;
  output: { kind: OutputKind; blend: BlendKind; vertsPerParticle: number };
  /** VX3: the `Value` columns post / spawn write to `B.probe`; absent = kernels without it. */
  probe?: ProbeColumn[];
}

export type LaneShaderOptions = {
  /** VX3: post and spawn write the probe rows (probe.ts). Default: no such code or binding. */
  probe?: boolean;
};

const COMMON = /* wgsl */ `
struct Particle { position: vec4f, velocity: vec4f, color: vec4f, attrib: vec4f, user: vec4f };
struct Lane {
  time: f32, dt: f32, throttle: f32, capacity: u32,
  spawnRequest: u32, frame: u32, vertsPerParticle: u32, flags: u32,
  vp: array<vec4f, ${VFX_PARAM_SLOTS / 4}>,
};
struct Counters {
  alive: atomic<u32>, dead: atomic<u32>, aliveNext: atomic<u32>, spawnBudget: atomic<u32>,
  spawned: atomic<u32>, requested: atomic<u32>, reseeded: atomic<u32>, r1: u32,
};
struct Args {
  updX: u32, updY: u32, updZ: u32, spX: u32, spY: u32, spZ: u32,
  drawVerts: u32, drawInstances: u32, drawFirstVertex: u32, drawFirstInstance: u32, r0: u32, r1: u32,
};
const LANE_HAS_DEPTH: u32 = ${LANE_FLAG.hasDepth}u;
const LANE_HAS_CONFIDENCE: u32 = ${LANE_FLAG.hasConfidence}u;
const LANE_HAS_MASK: u32 = ${LANE_FLAG.hasMask}u;
const LANE_RESET: u32 = ${LANE_FLAG.reset}u;
`;

/**
 * R416: the re-seed predicate (same rule as the free-particles template, on the f32 exponent bits:
 * a position component with |x| >= 2^LANE_RESEED_BOUND_EXP m or Inf / NaN, or an Inf / NaN
 * velocity component). Bits, not \`x != x\`: fast-math shader compilers may fold NaN compares.
 */
const RESEED_WGSL = /* wgsl */ `
fn vfxNeedsReseed(p: vec3f, v: vec3f) -> bool {
  let ep = (bitcast<vec3u>(p) >> vec3u(23u)) & vec3u(255u);
  let ev = (bitcast<vec3u>(v) >> vec3u(23u)) & vec3u(255u);
  return any(ep >= vec3u(${127 + LANE_RESEED_BOUND_EXP}u)) || any(ev == vec3u(255u));
}
`;

const CTX = /* wgsl */ `
struct Ctx { rng: u32, index: u32, count: u32 };
fn vfxPcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn ctxRand(ctx: ptr<function, Ctx>) -> f32 {
  (*ctx).rng = vfxPcg((*ctx).rng);
  return f32((*ctx).rng >> 8u) / 16777216.0;
}
fn P(k: u32) -> f32 { return lane.vp[k / 4u][k % 4u]; }
// Mirrors filter.ts passesFilter().
fn vfxPassesFilter(d: f32, conf: u32, person: bool, minConf: u32, human: bool, nonHuman: bool) -> bool {
  if (!(d > 0.0 && d < 1.0e9)) { return false; }
  if (conf < minConf) { return false; }
  return select(nonHuman, human, person);
}
`;

/**
 * A param's argument: its `Lane.vp` slot, or (G2b) its `{bind}` WGSL / `{expr}` function call
 * (`xp_<module>_<param>(&pt, &ctx)`, param-expr.ts) as an f32.
 */
function paramArg(n: ResolvedModule, name: string): string {
  const b = n.bindings[name];
  return b ? bindingArg(b) : `P(${n.slots[name]}u)`;
}

/** Locals read (the writer's `n_<module>.<name>`, else the fallback), then the param slots. */
function blockArgs(n: ResolvedModule, eff: ResolvedEffect): string[] {
  const args: string[] = [];
  for (const p of n.block.inputs) {
    const src = eff.locals.get(`${n.id}.${p.name}`);
    args.push(src ? `n_${src.module}.${src.port}` : (p.fallback ?? `${WGSL_TYPE[p.type]}()`));
  }
  for (const p of n.block.params) args.push(paramArg(n, p.name));
  return args;
}

/** G2a: `vm_<id>_module(&pt, &ctx, lane.time, lane.dt, <args>)` (custom-module.ts). */
function callCustom(n: ResolvedModule, eff: ResolvedEffect): string {
  const c = n.block.custom!;
  let pre = '';
  if (n.block.outputs.length > 0) {
    pre += `  var n_${n.id}: Out_${n.block.id};\n`;
    for (const o of n.block.outputs) {
      const src = eff.locals.get(`${n.id}.${o.name}`);
      if (src) pre += `  n_${n.id}.${o.name} = n_${src.module}.${src.port};\n`;
    }
  }
  const args = c.args.map((a) => {
    if (a.kind === 'local') {
      if (a.byPointer) return `&n_${n.id}.${a.name}`;
      const src = eff.locals.get(`${n.id}.${a.name}`);
      return src ? `n_${src.module}.${src.port}` : `${WGSL_TYPE[a.type as 'float']}()`;
    }
    const s = (name: string) => paramArg(n, name);
    switch (a.type) {
      case 'float':
        return s(a.name);
      case 'int':
        return `i32(${s(a.name)})`;
      case 'bool':
        return `(${s(a.name)} != 0.0)`;
      default: {
        const w = Number(a.type.slice(3));
        const comps = ['x', 'y', 'z', 'w'].slice(0, w).map((k) => s(`${a.name}_${k}`));
        return `vec${w}f(${comps.join(', ')})`;
      }
    }
  });
  return `${pre}  ${c.entry}(&pt, &ctx, lane.time, lane.dt${args.map((a) => `, ${a}`).join('')});\n`;
}

function callBlock(n: ResolvedModule, eff: ResolvedEffect, onKill: string): string {
  // G3-0: a disabled module keeps its declarations (blockFunctions / sharedDecls) but no call
  if (!n.enabled) return '';
  if (n.block.custom) return callCustom(n, eff);
  // G2c: a slot-seeded position source also gets the particle's slot.
  const slot = n.block.seedsSlot ? ', slot' : '';
  const call = `blk_${n.block.id}(&pt, &ctx${slot}${blockArgs(n, eff)
    .map((a) => `, ${a}`)
    .join('')})`;
  if (n.block.kills) return `  if (!${call}) {\n${onKill}  }\n`;
  if (n.block.outputs.length > 0 || n.block.rejects) {
    const rej = n.block.rejects ? `  if (!n_${n.id}.ok) { return; }\n` : '';
    return `  let n_${n.id} = ${call};\n${rej}`;
  }
  return `  ${call};\n`;
}

/** G2b: the compiled `{expr}` params of the nodes (functions + the f32 wrapper). */
function exprFunctions(nodes: readonly ResolvedModule[]): string[] {
  const out: string[] = [];
  for (const n of nodes)
    for (const b of Object.values(n.bindings))
      if (b.kind === 'expr')
        out.push(`// ---- ${b.entry}: ${b.expr.replace(/\n/g, ' ')}\n${b.functions}${b.wrapper}`);
  return out;
}

function blockFunctions(nodes: readonly ResolvedModule[]): string {
  const seen = new Map<string, BlockDef>();
  for (const n of nodes) seen.set(n.block.id, n.block);
  return [
    ...exprFunctions(nodes),
    ...[...seen.values()].map((b) => {
      if (!b.custom) return b.wgsl;
      const out = b.outputs.map((o) => `${o.name}: ${WGSL_TYPE[o.type]}`).join(', ');
      const struct = out ? `struct Out_${b.id} { ${out} };\n` : '';
      // the marker and the functions' first line are found by locateKernelMessage
      return `${struct}${customMarker(b.id, b.custom.path)}\n${b.custom.functions}`;
    }),
  ].join('\n');
}

/** Distinct shared buffers the nodes bind, sorted by name (binding = SHARED_BINDING_BASE + index). */
export function sharedSlots(nodes: readonly ResolvedModule[]): SharedSlot[] {
  const byName = new Map<string, BlockSharedBinding>();
  for (const n of nodes)
    for (const u of n.block.shared ?? []) {
      const prev = byName.get(u.name);
      if (prev && (prev.variable !== u.variable || prev.wgslType !== u.wgslType))
        throw new Error(`blocks disagree on how to bind shared ${u.name}`);
      // read-write wins over read when two blocks bind the same buffer
      if (!prev || u.access !== 'read') byName.set(u.name, u);
    }
  return [...byName.keys()]
    .sort()
    .map((name, i) => ({ binding: SHARED_BINDING_BASE + i, use: byName.get(name)! }));
}

function sharedDecls(nodes: readonly ResolvedModule[], slots: readonly SharedSlot[]): string {
  const preludes = new Map<string, string>();
  for (const n of nodes) for (const p of n.block.preludes ?? []) preludes.set(p.key, p.wgsl);
  const decls = slots.map(({ binding, use }) => {
    const space = use.kind === 'uniform' ? 'var<uniform>' : 'var<storage, read_write>';
    return `@group(${SHARED_GROUP}) @binding(${binding}) ${space} ${use.variable}: ${use.wgslType};`;
  });
  return [...preludes.values(), ...decls].join('\n');
}

const bindings = (list: [number, string][]) =>
  list.map(([b, decl]) => `@group(0) @binding(${b}) ${decl};`).join('\n');

/** Fixed kernels (graph-independent). */
export const PREPARE_WGSL = /* wgsl */ `
${COMMON}
${bindings([
  [B.lane, 'var<uniform> lane: Lane'],
  [B.counters, 'var<storage, read_write> counters: Counters'],
  [B.args, 'var<storage, read_write> args: Args'],
])}
@compute @workgroup_size(1) fn main() {
  let alive = atomicLoad(&counters.alive);
  let dead = atomicLoad(&counters.dead);
  let budget = min(lane.spawnRequest, dead);
  atomicStore(&counters.spawnBudget, budget);
  atomicStore(&counters.aliveNext, 0u);
  atomicStore(&counters.spawned, 0u);
  atomicStore(&counters.requested, lane.spawnRequest);
  args.updX = (alive + 63u) / 64u; args.updY = 1u; args.updZ = 1u;
  args.spX = (budget + 63u) / 64u; args.spY = 1u; args.spZ = 1u;
}
`;

export const FINALIZE_WGSL = /* wgsl */ `
${COMMON}
${bindings([
  [B.lane, 'var<uniform> lane: Lane'],
  [B.counters, 'var<storage, read_write> counters: Counters'],
  [B.args, 'var<storage, read_write> args: Args'],
])}
@compute @workgroup_size(1) fn main() {
  let n = atomicLoad(&counters.aliveNext);
  atomicStore(&counters.alive, n);
  args.drawVerts = lane.vertsPerParticle;
  args.drawInstances = n;
  args.drawFirstVertex = 0u;
  args.drawFirstInstance = 0u;
}
`;

const INTEGRATE =
  '  // G2a: the integration the removed update kernel did (same point of the frame, same f32 order).\n' +
  '  pt.position = vec4f(pt.position.xyz + pt.velocity.xyz * lane.dt, pt.position.w);\n';

function postKernel(eff: ResolvedEffect, probe: boolean): string {
  const kill = `${killExt(eff)}    let d = atomicAdd(&counters.dead, 1u);\n    deadList[d] = slot;\n    return;\n`;
  const body = eff.update.map((n) => callBlock(n, eff, kill)).join('');
  // G2c: a slot-seeded source re-seeds a diverged / reset particle in place (the stage-1 rule:
  // the buffer never holds a diverged particle, slot i restarts at spawn i), also after the modules.
  const src = positionSource(eff);
  const inPlace = src.block.seedsSlot === true;
  const reseed = inPlace ? callBlock(src, eff, '') : kill;
  const after = inPlace
    ? `  if (vfxNeedsReseed(pt.position.xyz, pt.velocity.xyz)) {\n    atomicAdd(&counters.reseeded, 1u);\n  ${reseed}  }\n`
    : '';
  return /* wgsl */ `
${COMMON}
${CAMERA_WGSL}
${bindings([
  [B.cam, 'var<uniform> cam: Camera'],
  [B.lane, 'var<uniform> lane: Lane'],
  [B.particles, 'var<storage, read_write> particles: array<Particle>'],
  [B.counters, 'var<storage, read_write> counters: Counters'],
  [B.dead, 'var<storage, read_write> deadList: array<u32>'],
  [B.aliveNext, 'var<storage, read_write> aliveNext: array<u32>'],
  [B.aliveCur, 'var<storage, read_write> aliveCur: array<u32>'],
])}
${probe ? probeDecl(eff, B.probe) : ''}${sharedDecls(eff.update, sharedSlots(eff.update))}
${CTX}
${postExtDecls(eff)}
${RESEED_WGSL}
${blockFunctions(inPlace ? [src, ...eff.update] : eff.update)}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= atomicLoad(&counters.alive)) { return; }
  let slot = aliveCur[i];
  var pt = particles[slot];
  var ctx: Ctx;
  ctx.rng = vfxPcg(slot ^ vfxPcg(lane.frame + 0x9e3779b9u));
  ctx.index = i;
  ctx.count = atomicLoad(&counters.alive);
${inPlace ? '' : INTEGRATE}  // R416: after the integration, before the modules: a diverged particle (or every particle on
  // particles.reset) takes the kill path; the spawn kernel refills the slot.
${inPlace ? '  // G2c: a slot-seeded source re-seeds in place, before the integration.\n' : ''}  let vfxReset = (lane.flags & LANE_RESET) != 0u;
  if (vfxReset || vfxNeedsReseed(pt.position.xyz, pt.velocity.xyz)) {
    if (!vfxReset) { atomicAdd(&counters.reseeded, 1u); }
${inPlace ? `  ${reseed}` : kill}  }
${inPlace ? INTEGRATE : ''}${body}${after}${probe ? probeWrite(eff, 'update') : ''}  particles[slot] = pt;
  let a = atomicAdd(&counters.aliveNext, 1u);
  aliveNext[a] = slot;
}
`;
}

function spawnKernel(eff: ResolvedEffect, probe: boolean): string {
  const nodes = eff.initialize;
  const body = nodes.map((n) => callBlock(n, eff, '    return;\n')).join('');
  // G2c: a slot-seeded source needs the slot first (validateEffect: no module rejects then).
  const take = '  let d = atomicSub(&counters.dead, 1u) - 1u;\n  let slot = deadList[d];\n';
  const early = positionSource(eff).block.seedsSlot === true;
  return /* wgsl */ `
${COMMON}
${CAMERA_WGSL}
${bindings([
  [B.cam, 'var<uniform> cam: Camera'],
  [B.lane, 'var<uniform> lane: Lane'],
  [B.particles, 'var<storage, read_write> particles: array<Particle>'],
  [B.counters, 'var<storage, read_write> counters: Counters'],
  [B.dead, 'var<storage, read_write> deadList: array<u32>'],
  [B.aliveNext, 'var<storage, read_write> aliveNext: array<u32>'],
  [B.depth, 'var depthTex: texture_2d<f32>'],
  [B.confidence, 'var confTex: texture_2d<f32>'],
  [B.mask, 'var maskTex: texture_2d<f32>'],
  [B.rgb, 'var rgbTex: texture_2d<f32>'],
  [B.sampler, 'var rgbSampler: sampler'],
])}
${probe ? probeDecl(eff, B.probe) : ''}${sharedDecls(nodes, sharedSlots(nodes))}
${CTX}
${spawnExtDecls(eff)}
${blockFunctions(nodes)}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  let budget = atomicLoad(&counters.spawnBudget);
  if (i >= budget) { return; }
  var ctx: Ctx;
  ctx.rng = vfxPcg(i ^ vfxPcg(lane.frame * 1664525u + 1013904223u));
  ctx.index = i;
  ctx.count = budget;
  var pt: Particle;
  pt.position = vec4f(0.0);
  pt.velocity = vec4f(0.0, 0.0, 0.0, 1.0);
  pt.color = vec4f(1.0);
  pt.attrib = vec4f(0.01, ctxRand(&ctx), -1.0, 0.0); // z = strip id (-1 none), w = event seq (trails.ts)
  pt.user = vec4f(0.0);
${early ? take : ''}${body}${early ? '' : `  // Accepted: take a dead slot (budget <= dead, so this never underflows).\n${take}`}${probe ? probeWrite(eff, 'initialize') : ''}  particles[slot] = pt;
  let a = atomicAdd(&counters.aliveNext, 1u);
  aliveNext[a] = slot;
  atomicAdd(&counters.spawned, 1u);
}
`;
}

function renderShader(eff: ResolvedEffect): {
  code: string;
  lit?: string;
  output: LaneShaders['output'];
} {
  const out = eff.render;
  const head = `
${COMMON}
${CAMERA_WGSL}
${bindings([
  [B.cam, 'var<uniform> cam: Camera'],
  [B.lane, 'var<uniform> lane: Lane'],
  [B.particles, 'var<storage, read> particles: array<Particle>'],
  [B.aliveCur, 'var<storage, read> aliveList: array<u32>'],
  [B.model, 'var<uniform> xf: LaneModel'],
])}
${LANE_MODEL_WGSL}fn P(k: u32) -> f32 { return lane.vp[k / 4u][k % 4u]; }
`;
  if (out.block.id === 'OutputMesh') {
    return {
      code: meshRenderShader(head, out),
      lit: meshRenderShaderLit(head, out),
      output: {
        kind: 'mesh',
        blend: 'alpha',
        vertsPerParticle: meshVertexCount(String(out.raw['mesh'])),
      },
    };
  }
  const head2 = `${head}
struct VOut { @builtin(position) pos: vec4f, @location(0) color: vec4f };
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  return vec4f(i.color.rgb * i.color.a, i.color.a);
}
`;
  if (out.block.id === 'OutputStrip') {
    // The ribbon shader lives in trails-codegen.ts (own bind group layout, `draw` not indirect).
    return { code: '', output: { kind: 'strip', blend: 'alpha', vertsPerParticle: 0 } };
  }
  if (out.block.id === 'OutputPoint') {
    return {
      code: `${head2}
@vertex fn vs(@builtin(instance_index) ii: u32) -> VOut {
  let pt = particles[aliveList[ii]];
  var o: VOut;
  o.pos = cam.viewProj * vfxWorld(pt.position.xyz);
  o.color = vec4f(pt.color.rgb * P(${out.slots['emissive']}u), pt.color.a);
  return o;
}
`,
      output: { kind: 'point', blend: 'alpha', vertsPerParticle: 1 },
    };
  }
  if (out.block.id === 'OutputFreePoint') {
    // The free particles in the world: pixel-sized additive quads, the colour rule of the stage-1
    // view (free/render.ts particleColor) with live params.
    // FU1: Throttle thins by slot (freeDrawCount, free/world.ts), so the same particles are
    // drawn every frame; the alive list's order changes every step. A culled quad is outside clip.
    const p = (name: string): string => `P(${out.slots[name]}u)`;
    const rgb = (name: string): string =>
      `vec3f(${p(`${name}R`)}, ${p(`${name}G`)}, ${p(`${name}B`)})`;
    return {
      code: `${head2}
${FREE_CORNERS_WGSL}
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  let slot = aliveList[ii];
  let drawn = u32(floor(f32(lane.capacity) * lane.throttle * lane.throttle + 0.5));
  if (slot >= drawn) {
    var o: VOut;
    o.pos = vec4f(0.0, 0.0, -2.0, 1.0);
    return o;
  }
  let pt = particles[slot];
  let corner = CORNERS[vi];
  let clip = cam.viewProj * vfxWorld(pt.position.xyz);
  let res = max(cam.nearFarSize.zw, vec2f(1.0));
  let speed = clamp(length(pt.velocity.xyz) * ${FREE_COLOR.speedScale}, 0.0, 1.0);
  let rgb = mix(${rgb('slow')}, ${rgb('fast')}, speed);
  var o: VOut;
  o.pos = vec4f(clip.xy + corner * (2.0 * ${p('pointSize')}) / res * clip.w, clip.zw);
  o.color = vec4f(rgb * ${FREE_COLOR.weight} * ${p('opacity')} * ${p('emissive')} * pt.color.rgb, 1.0);
  return o;
}
`,
      output: { kind: 'quad', blend: 'additive', vertsPerParticle: 6 },
    };
  }
  const blend: BlendKind = out.raw['blend'] === 'additive' ? 'additive' : 'alpha';
  return {
    code: `${head2}
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  let pt = particles[aliveList[ii]];
  var corner = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
                               vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let half = 0.5 * pt.attrib.x * P(${out.slots['sizeScale']}u) * xf.sizeScale;
  var v = cam.view * vfxWorld(pt.position.xyz);
  v = vec4f(v.xy + corner[vi] * half, v.zw);
  var o: VOut;
  o.pos = cam.proj * v;
  o.color = vec4f(pt.color.rgb * P(${out.slots['emissive']}u), pt.color.a);
  return o;
}
`,
    output: { kind: 'quad', blend, vertsPerParticle: 6 },
  };
}

/**
 * VX3: why `eff` cannot run with the probe buffer on a device with `limit` storage buffers per
 * stage, or null. Counts what lane-gpu.ts binds: group 0, Trails, the shared storage buffers.
 */
export function probeUnsupportedReason(eff: ResolvedEffect, limit: number): string | null {
  const trails = hasTrails(eff);
  const shared = (nodes: readonly ResolvedModule[]) =>
    sharedSlots(nodes).filter((s) => s.use.kind !== 'uniform').length;
  const used = {
    update: 5 + (trails ? 2 : 0) + shared(eff.update),
    initialize: 4 + (trails ? 1 : 0) + shared(eff.initialize),
  };
  for (const stage of ['update', 'initialize'] as const)
    if (used[stage] + 1 > limit)
      return `the ${stage} stage of effect "${eff.def.id}" uses ${used[stage]} of ${limit} storage buffers; the value table needs one more`;
  return null;
}

/** Generate every WGSL module of a lane from its resolved effect. */
export function generateLaneShaders(eff: ResolvedEffect, o: LaneShaderOptions = {}): LaneShaders {
  const probe = o.probe === true;
  const r = renderShader(eff);
  const trails = trailsShaders(eff, COMMON, CAMERA_WGSL);
  return {
    shared: { post: sharedSlots(eff.update), spawn: sharedSlots(eff.initialize) },
    prepare: PREPARE_WGSL,
    post: postKernel(eff, probe),
    spawn: spawnKernel(eff, probe),
    finalize: FINALIZE_WGSL,
    render: r.code,
    renderLit: trails ? null : (r.lit ?? null),
    trails,
    output: trails ? { kind: 'strip', blend: trails.blend, vertsPerParticle: 0 } : r.output,
    ...(probe ? { probe: probeColumns(eff) } : {}),
  };
}
