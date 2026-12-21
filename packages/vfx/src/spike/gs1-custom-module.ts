/**
 * **G-S1 spike** (decision 0043 "G-S1 result"; not used by the app): a custom GLSL module between
 * two built-in update blocks, option (c). The module is compiled alone (GLSL -> naga -> WGSL
 * functions prefixed `vm_<id>_`, `compileVfxModuleSpike` in the shader-compiler wasm) and its
 * functions are spliced into the lane's WGSL `post` kernel, with one call after a given block.
 * The built-in blocks stay WGSL; the atomics they and the kernel use never pass naga's GLSL
 * frontend (which has none).
 *
 * In production (G1) `codegen.ts` emits the call itself from the stack; here the generated kernel
 * is patched as text so nothing the app runs changes.
 */
import { generateLaneShaders } from '../codegen';
import { POINT_CLOUD } from '../effects/point-cloud';
import { resolveEffect, type EffectDef, type ResolvedEffect } from '../schema';

/** A compiled custom module (the `compileVfxModuleSpike` result fields the splice needs). */
export interface CustomModuleSpike {
  /** Prefixed WGSL items (constants, structs, functions); the kernel declares `Particle`. */
  wgsl: string;
  /** WGSL entry: `fn <entry>(particle: ptr<function, Particle>, time, deltaTime, ...params)`. */
  entry: string;
  /** `Lane.vp` slot of each param, in call order. */
  paramSlots: number[];
}

/** The custom module the spike runs (GLSL, as a user would write it). */
export const GS1_CURL_GLSL = `const float K = 1.7;
vec3 curlish(vec3 p, float t) {
    return vec3(sin(p.y * K + t), cos(p.x * K), 1.0);
}
void module(inout Particle particle, float time, float deltaTime, float strength) {
    particle.velocity.xyz += curlish(particle.position.xyz, time) * strength * deltaTime;
}
`;

/** CPU mirror of {@link GS1_CURL_GLSL}'s `module` (f64; the GPU check allows f32 error). */
export function gs1CurlCpu(
  p: readonly number[],
  v: readonly number[],
  time: number,
  dt: number,
  strength: number,
): number[] {
  const K = 1.7;
  const c = [Math.sin(p[1]! * K + time), Math.cos(p[0]! * K), 1];
  return [0, 1, 2].map((i) => v[i]! + c[i]! * strength * dt);
}

/** Update stack of the spike effect: drag1 -> (custom) -> drag2 -> age. */
export const GS1_DRAG1 = 1.5;
export const GS1_DRAG2 = 4;
export const GS1_SPIKE_EFFECT: EffectDef = {
  ...POINT_CLOUD,
  id: 'gs1spike',
  name: 'G-S1 spike',
  capacity: 4096,
  nodes: [
    ...POINT_CLOUD.nodes.filter((n) => n.block !== 'AgeAndKill'),
    { id: 'drag1', block: 'Drag', params: { coefficient: GS1_DRAG1 } },
    { id: 'drag2', block: 'Drag', params: { coefficient: GS1_DRAG2 } },
    { id: 'age', block: 'AgeAndKill' },
  ],
};

export function resolveGs1SpikeEffect(): ResolvedEffect {
  return resolveEffect(GS1_SPIKE_EFFECT);
}

/** First free `Lane.vp` slot after the effect's own params. */
export function firstFreeSlot(eff: ResolvedEffect): number {
  let max = -1;
  for (const n of [eff.spawn, ...eff.initialize, ...eff.update, eff.output])
    for (const s of Object.values(n.slots)) max = Math.max(max, s);
  return max + 1;
}

const KERNEL_MAIN = '@compute @workgroup_size(64) fn main(';

/**
 * Splice `m` into `postWgsl` (the `post` kernel of `eff`): its items before the kernel's `main`,
 * its call right after the call of update node `afterNode` (a plain block: no outputs, no kill /
 * reject). Throws when the node is not such a block.
 */
export function spliceCustomModule(
  postWgsl: string,
  eff: ResolvedEffect,
  afterNode: string,
  m: CustomModuleSpike,
): string {
  const idx = eff.update.findIndex((n) => n.id === afterNode);
  const node = eff.update[idx];
  if (!node) throw new Error(`no update node ${afterNode}`);
  if (node.block.kills || node.block.rejects || node.block.outputs.length > 0)
    throw new Error(`${afterNode}: the spike splices only after a plain block`);
  const mainAt = postWgsl.indexOf(KERNEL_MAIN);
  if (mainAt < 0) throw new Error('post kernel main not found');
  // The body calls the update blocks in stack order, one `blk_` per node.
  let at = mainAt;
  for (let k = 0; k <= idx; k++) {
    at = postWgsl.indexOf('blk_', at + 1);
    if (at < 0) throw new Error('block call not found');
  }
  const eol = postWgsl.indexOf('\n', at) + 1;
  const args = m.paramSlots.map((s) => `, P(${s}u)`).join('');
  const call = `  ${m.entry}(&pt, lane.time, lane.dt${args}); // G-S1 custom module\n`;
  return (
    postWgsl.slice(0, mainAt) +
    `// ---- G-S1 custom module ----\n${m.wgsl}// ---- end custom module ----\n` +
    postWgsl.slice(mainAt, eol) +
    call +
    postWgsl.slice(eol)
  );
}

/** The spike effect's post kernel with the curl module after `drag1` (param at the first free slot). */
export function gs1SplicedPostKernel(
  eff: ResolvedEffect,
  compiled: { wgsl: string; entry: string; params: readonly string[] },
): { post: string; base: string; strengthSlot: number } {
  const base = generateLaneShaders(eff).post;
  const strengthSlot = firstFreeSlot(eff);
  const post = spliceCustomModule(base, eff, 'drag1', {
    wgsl: compiled.wgsl,
    entry: compiled.entry,
    paramSlots: compiled.params.map((_, i) => strengthSlot + i),
  });
  return { post, base, strengthSlot };
}
