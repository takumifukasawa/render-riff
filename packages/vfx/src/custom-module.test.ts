/// <reference types="node" />
// G2a: custom GLSL modules in the stack (compiled by the shader-compiler wasm, spliced by codegen).
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { generateLaneShaders } from './codegen';
import {
  customModuleRefs,
  loadCustomModules,
  locateKernelMessage,
  type CustomModuleInput,
} from './custom-module';
import { checkEffectDoc } from './effect-api';
import { POINT_CLOUD } from './effects/point-cloud';
import { validateEffect, type EffectDef } from './schema';

const sc = loadShaderCompiler();

/** Same helper name (`swirl`) and constant (`K`) in both files: the `vm_<id>_` prefix keeps them apart. */
const CURL = `/* rr-module
{
  "doc": "Curl-like swirl.",
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.velocity"],
  "params": { "strength": {"type": "float", "default": 1, "doc": "Swirl strength."} }
}
*/
const float K = 1.7;
vec3 swirl(vec3 p, float t) {
    return vec3(sin(p.y * K + t), cos(p.x * K), 1.0);
}
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float strength) {
    particle.velocity.xyz += swirl(particle.position.xyz, time) * strength * deltaTime;
}
`;
const HEAT = `/* rr-module
{
  "reads": ["particle.user"],
  "writes": ["particle.user"],
  "user": {"heat": "x"},
  "params": {
    "dir": {"type": "vec3", "default": [0, 1, 0], "doc": "Direction."},
    "on": {"type": "bool", "default": true, "doc": "Enabled."}
  }
}
*/
const float K = 2.0;
float swirl(float h) { return h * K; }
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, vec3 dir, bool on) {
    if (on) { particle.heat = swirl(particle.heat) + ctxRand(ctx) * dir.y * deltaTime; }
}
`;

const file = (id: string, path: string, source: string): [string, CustomModuleInput] => [
  id,
  { path, source, compiled: sc.compileVfxModule(id, source) },
];

function effect(): EffectDef {
  return {
    ...structuredClone(POINT_CLOUD),
    update: [
      { id: 'drag1', module: 'Drag', params: { coefficient: 1.5 } },
      { id: 'curl', module: 'curl.glsl', params: { strength: 2 } },
      { id: 'heat', module: 'heat.glsl', params: { dir_y: 3 } },
      { id: 'drag2', module: 'Drag', params: { coefficient: 4 } },
      { id: 'age', module: 'AgeAndKill' },
    ],
  };
}
const modules = () => new Map([file('curl', 'curl.glsl', CURL), file('heat', 'heat.glsl', HEAT)]);

describe('G2a custom modules', () => {
  it('lists the module files of an effect', () => {
    expect(customModuleRefs(effect())).toEqual([
      { id: 'curl', path: 'curl.glsl', stage: 'update' },
      { id: 'heat', path: 'heat.glsl', stage: 'update' },
    ]);
  });

  it('two modules with the same helper name: the post kernel validates in naga', () => {
    const r = validateEffect(effect(), undefined, modules());
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const post = generateLaneShaders(r.effect).post;
    const v = sc.validateWgsl(post);
    expect(v.message).toBeNull();
    expect(v.ok).toBe(true);
  });

  it('calls the modules in stack order between the two built-ins, params in their slots', () => {
    const r = validateEffect(effect(), undefined, modules());
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const [d1, curl, heat, d2] = r.effect.update;
    const body = generateLaneShaders(r.effect).post.split('fn main(')[1]!;
    const at = (s: string) => body.indexOf(s);
    const c1 = at(`blk_Drag(&pt, &ctx, P(${d1!.slots['coefficient']}u))`);
    const cc = at(`vm_curl_module(&pt, &ctx, lane.time, lane.dt, P(${curl!.slots['strength']}u))`);
    const dir = ['x', 'y', 'z'].map((c) => `P(${heat!.slots[`dir_${c}`]}u)`).join(', ');
    const ch = at(
      `vm_heat_module(&pt, &ctx, lane.time, lane.dt, vec3f(${dir}), (P(${heat!.slots['on']}u) != 0.0))`,
    );
    const c2 = at(`blk_Drag(&pt, &ctx, P(${d2!.slots['coefficient']}u))`);
    expect(c1).toBeGreaterThan(0);
    expect(cc).toBeGreaterThan(c1);
    expect(ch).toBeGreaterThan(cc);
    expect(c2).toBeGreaterThan(ch);
    expect(r.effect.paramValues[curl!.slots['strength']!]).toBe(2);
    expect(r.effect.paramValues[heat!.slots['dir_y']!]).toBe(3);
    expect(r.effect.paramValues[heat!.slots['on']!]).toBe(1);
  });

  it('a compile error of a module file comes back with the file line', () => {
    const broken = CURL.replace('* strength', '* strenght');
    const r = validateEffect(
      effect(),
      undefined,
      new Map([...modules(), file('curl', 'curl.glsl', broken)]),
    );
    expect(r.ok).toBe(false);
    const line = broken.split('\n').findIndex((l) => l.includes('strenght')) + 1;
    if (!r.ok) expect(r.errors.join('\n')).toContain(`update.curl: curl.glsl:${line}: `);
  });

  it('a module that is not loaded is an error naming the module', () => {
    const r = validateEffect(effect(), undefined, new Map([file('heat', 'heat.glsl', HEAT)]));
    expect(r.ok ? [] : r.errors).toContainEqual(
      'update.curl.module: custom module curl.glsl is not loaded',
    );
  });

  it('a WGSL error inside a module maps back to the module file line', () => {
    const r = validateEffect(effect(), undefined, modules());
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const post = generateLaneShaders(r.effect).post;
    const lines = post.split('\n');
    // the kernel line holding the curl module's `velocity` store, and the file line of the GLSL
    const marker = lines.findIndex((l) => l.startsWith('// ---- custom module vm_curl'));
    const k = lines.findIndex((l, i) => i > marker && l.includes('.velocity'));
    expect(k).toBeGreaterThan(0);
    const col = lines[k]!.indexOf('velocity') + 1;
    const at = locateKernelMessage(
      post,
      r.effect.update.map((n) => n.block),
      k + 1,
      col,
    );
    const glslLine = CURL.split('\n').findIndex((l) => l.includes('particle.velocity.xyz +=')) + 1;
    expect(at).toEqual({ path: 'curl.glsl', line: glslLine });
    // a line of the built-in part is not a module line
    expect(
      locateKernelMessage(
        post,
        r.effect.update.map((n) => n.block),
        2,
        1,
      ),
    ).toBeNull();
  });
});

describe('loadCustomModules (G2a: module files end to end)', () => {
  it('reads and compiles every referenced file; the effect then checks; a missing file is reported', async () => {
    const files: Record<string, string> = { 'curl.glsl': CURL, 'heat.glsl': HEAT };
    const doc = { ...effect(), id: 'mine', name: 'mine' };
    const read = async (p: string) => {
      const t = files[p];
      if (t === undefined) throw new Error('ENOENT');
      return t;
    };
    const compile = async (id: string, src: string) => sc.compileVfxModule(id, src);
    const r = await loadCustomModules(doc, read, compile);
    expect(r.errors).toEqual([]);
    expect([...r.modules.keys()].sort()).toEqual(['curl', 'heat']);
    expect(checkEffectDoc('mine', doc, r.modules).ok).toBe(true);
    // without modules the effect does not validate
    const none = checkEffectDoc('mine', doc);
    expect(none.ok).toBe(false);
    delete files['heat.glsl'];
    const missing = await loadCustomModules(doc, read, compile);
    expect(missing.errors).toEqual(['vfx/heat.glsl: cannot read: ENOENT']);
    const bad = checkEffectDoc('mine', doc, missing.modules);
    expect(bad.ok ? [] : bad.errors.join('\n')).toMatch(/heat\.glsl is not loaded/);
  });
});
