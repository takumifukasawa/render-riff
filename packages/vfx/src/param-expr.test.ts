/// <reference types="node" />
// G2b: param values as {bind} / {expr} (compiled with the G0c module compiler, placed as call args).
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { generateLaneShaders } from './codegen';
import { loadCustomModules, type CustomModuleInput } from './custom-module';
import { checkEffectDoc } from './effect-api';
import { POINT_CLOUD } from './effects/point-cloud';
import { laneParamSchema } from './lane-params';
import { exprCompileId, exprModuleSource, paramExpressions } from './param-expr';
import { validateEffect, type EffectDef, type EffectModule } from './schema';

const sc = loadShaderCompiler();

const GROW = `/* rr-module
{
  "doc": "Set the size.",
  "reads": [],
  "writes": ["particle.attrib"],
  "params": {
    "size": {"type": "float", "default": 0.01, "doc": "Size (m)."},
    "steps": {"type": "int", "default": 1, "doc": "Steps."},
    "on": {"type": "bool", "default": true, "doc": "On."}
  }
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float size, int steps, bool on) {
    if (on) { particle.attrib.x = size * float(steps); }
}
`;

function effect(grow: Record<string, unknown>, drag: Record<string, unknown> = {}): EffectDef {
  return {
    ...structuredClone(POINT_CLOUD),
    update: [
      { id: 'age', module: 'AgeAndKill' },
      { id: 'drag', module: 'Drag', params: drag } as EffectModule,
      { id: 'grow', module: 'grow.glsl', params: grow } as EffectModule,
    ],
  };
}

async function modulesOf(doc: unknown): Promise<Map<string, CustomModuleInput>> {
  const r = await loadCustomModules(
    doc,
    async (path) => {
      if (path === 'grow.glsl') return GROW;
      throw new Error(`no ${path}`);
    },
    async (id, source) => sc.compileVfxModule(id, source),
  );
  expect(r.errors).toEqual([]);
  return r.modules;
}

async function check(doc: EffectDef) {
  return validateEffect(doc, undefined, await modulesOf(doc));
}

const mainOf = (wgsl: string) => wgsl.split('fn main(')[1]!;

describe('G2b param bindings', () => {
  it('{bind}: the named value is the call argument (no slot read)', async () => {
    const r = await check(effect({}, { coefficient: { bind: 'particle.age01' } }));
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const post = generateLaneShaders(r.effect).post;
    expect(mainOf(post)).toContain(
      'blk_Drag(&pt, &ctx, (clamp(pt.position.w / max(pt.velocity.w, 1e-6), 0.0, 1.0)));',
    );
    expect(sc.validateWgsl(post).message).toBeNull();
  });

  it('{expr}: compiled to a WGSL function whose call is the argument; int params get i32()', async () => {
    const doc = effect({
      size: { expr: '0.02 + 0.3 * particle.age01' },
      steps: { expr: 'floor(time) + 1.0' },
    });
    expect(paramExpressions(doc).map((e) => `${e.moduleId}.${e.param}`)).toEqual([
      'grow.size',
      'grow.steps',
    ]);
    const r = await check(doc);
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const post = generateLaneShaders(r.effect).post;
    const grow = r.effect.update.find((m) => m.id === 'grow')!;
    expect(mainOf(post)).toContain(
      `vm_grow_module(&pt, &ctx, lane.time, lane.dt, xp_grow_size(&pt, &ctx), i32(xp_grow_steps(&pt, &ctx)), (P(${grow.slots['on']}u) != 0.0));`,
    );
    expect(post).toContain(
      'fn xp_grow_size(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>) -> f32 {',
    );
    expect(post).toContain('fn vm_xp_grow_size_module(');
    const v = sc.validateWgsl(post);
    expect(v.message).toBeNull();
    // the slots stay where they were (a bound param keeps its slot), and it is not a live param
    const plain = await check(effect({}));
    if (!plain.ok) throw new Error(plain.errors.join('\n'));
    expect(grow.slots).toEqual(plain.effect.update.find((m) => m.id === 'grow')!.slots);
    const ids = laneParamSchema(r.effect).params.map((p) => p.id);
    expect(ids).toContain('grow.on');
    expect(ids).not.toContain('grow.size');
  });

  it('expression errors come back as <stage>.<module id>.<param>:<column inside the expression>', async () => {
    const bad = async (expr: string) => {
      const r = await check(effect({ size: { expr } }));
      return r.ok ? [] : r.errors;
    };
    expect(await bad('0.4 * nope')).toEqual(['update.grow.size:7: Unknown variable: nope']);
    // the column is in the text as written, after a name that was rewritten
    expect((await bad('particle.age01 * nope'))[0]).toMatch(/^update\.grow\.size:18: /);
    expect(await bad('1.0 + particle.foo')).toEqual([
      expect.stringMatching(/^update\.grow\.size:7: unknown attribute particle\.foo/),
    ]);
    // through the file check (vfx.check / vfx.apply)
    const doc = effect({ size: { expr: '0.4 * nope' } });
    const c = checkEffectDoc('sparks', doc, await modulesOf(doc));
    expect(c.ok).toBe(false);
    if (!c.ok)
      expect(c.errors).toContain('vfx/sparks.vfx.json: update.grow.size:7: Unknown variable: nope');
  });

  it('the attributes an expression or a bind reads enter the module reads', async () => {
    const r = await check(
      effect(
        { size: { expr: 'particle.size + particle.user.x' } },
        { coefficient: { bind: 'particle.speed' } },
      ),
    );
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const grow = r.effect.update.find((m) => m.id === 'grow')!;
    expect(grow.block.reads).toEqual(['particle.attrib', 'particle.user']);
    const drag = r.effect.update.find((m) => m.id === 'drag')!;
    expect(drag.block.reads).toEqual(['particle.velocity']);
    expect(exprModuleSource('particle.size + particle.user.x')).toContain(
      '"reads": ["particle.attrib", "particle.user"]',
    );
  });

  it('VS1: a comment ends at its line break; names in it are not read; columns stay', async () => {
    const src = exprModuleSource('0.004 // base particle.user.x\n + 0.002 /* a\nb */ * 2.0');
    expect(src).toMatch(/\n0\.004 {26}\+ 0\.002 {11}\* 2\.0\n/);
    expect(src).toContain('"reads": []');
    const r = await check(effect({ size: { expr: '1.0 // é\n + nope' } }));
    expect(r.ok ? [] : r.errors).toEqual(['update.grow.size:13: Unknown variable: nope']);
  });

  it('refuses a binding where it cannot go, an unknown bind, two keys', async () => {
    const doc = effect({ on: { bind: 'time' } }, { coefficient: { bind: 'particle.nope' } });
    doc.render = [{ id: 'out', module: 'OutputQuad', params: { sizeScale: { bind: 'time' } } }];
    const r = await check(doc);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^update\.grow\.on: a bool param cannot be/),
        expect.stringMatching(/^update\.drag\.coefficient: unknown bind "particle\.nope"/),
        expect.stringMatching(/^render\.out\.sizeScale: only initialize \/ update params/),
      ]),
    );
    const two = await check(effect({ size: { bind: 'time', expr: '1.0' } }));
    expect(two.ok ? [] : two.errors).toEqual([
      'update.grow.size: expected exactly one of {bind} or {expr}',
    ]);
  });
});

describe('G-R1 F9: expression compile ids', () => {
  it('are distinct for distinct (module, param) pairs, ids with `_` included', () => {
    expect(exprCompileId('a_b', 'c')).not.toBe(exprCompileId('a', 'b_c'));
    expect(exprCompileId('grow', 'size')).toBe('xp_grow_size'); // no `_`: the short form
    const parts = ['a', 'b', 'a_b', 'b_c', 'c', 'a_b_c', 'x1', 'x_1', '_c', 'a_'];
    const seen = new Map<string, string>();
    for (const m of parts)
      for (const p of parts) {
        const id = exprCompileId(m, p);
        expect(id).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
        expect(seen.get(id) ?? `${m}.${p}`).toBe(`${m}.${p}`);
        seen.set(id, `${m}.${p}`);
      }
  });
});
