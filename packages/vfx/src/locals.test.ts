/// <reference types="node" />
// VX1: the `Value` module and `local.*` in {expr} / {bind} params.
import { describe, expect, it } from 'vitest';
import { getParam, setParam } from '@render-riff/params';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { generateLaneShaders } from './codegen';
import { effectNeedsCompiler, loadCustomModules } from './custom-module';
import { vfxBlocksInfo } from './effect-api';
import { POINT_CLOUD } from './effects/point-cloud';
import { filterLaneOverrides } from './lane-overrides';
import { laneParamSchema } from './lane-params';
import { lastLocalWriter, type StackWriter } from './locals';
import { effectModules, validateEffect, type EffectDef, type EffectModule } from './schema';
import { createVfxLayer, paramsVfxLayer, rebuildStateVfxLayer } from './vfx-layer';

const sc = loadShaderCompiler();

/** A custom module writing `local.<name>`; `body` may be broken. */
const writes = (name: string, type: string, body: string) => `/* rr-module
{ "reads": [], "writes": ["local.${name}"] }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, out ${type} ${name}) {
    ${body}
}
`;
const READER = `/* rr-module
{ "reads": ["local.wind"], "writes": ["particle.velocity"] }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, vec3 wind) {
    particle.velocity.xyz += wind * deltaTime;
}
`;
const FILES: Record<string, string> = {
  'reader.glsl': READER,
  'wind.glsl': writes('wind', 'vec3', 'wind = vec3(1.0, 2.0, 3.0);'),
  'gain.glsl': writes('gain', 'float', 'gain = 7.0;'),
  'broken.glsl': writes('wind', 'vec3', 'wind = nope;'),
};

const value = (id: string, v?: unknown, more: object = {}): EffectModule =>
  ({
    id,
    module: 'Value',
    ...(v !== undefined ? { params: { value: v } } : {}),
    ...more,
  }) as EffectModule;
const drag = (coefficient: unknown, more: object = {}): EffectModule =>
  ({ id: 'drag', module: 'Drag', params: { coefficient }, ...more }) as EffectModule;
const file = (id: string, module: string, more: object = {}): EffectModule => ({
  id,
  module,
  ...more,
});

const effect = (update: EffectModule[], initialize: EffectModule[] = []): EffectDef => ({
  ...structuredClone(POINT_CLOUD),
  initialize: [...structuredClone(POINT_CLOUD.initialize), ...initialize],
  update: [...update, { id: 'age', module: 'AgeAndKill' }],
});

async function check(doc: EffectDef) {
  const compiled: string[] = [];
  const r = await loadCustomModules(
    doc,
    async (path) => {
      if (FILES[path] === undefined) throw new Error(`no ${path}`);
      return FILES[path];
    },
    async (id, source) => {
      compiled.push(id);
      return sc.compileVfxModule(id, source);
    },
  );
  return { result: validateEffect(doc, undefined, r.modules), compiled, loadErrors: r.errors };
}
async function resolved(doc: EffectDef) {
  const { result } = await check(doc);
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return result.effect;
}
async function errors(doc: EffectDef): Promise<string[]> {
  const { result } = await check(doc);
  return result.ok ? [] : result.errors;
}
const mainOf = (wgsl: string) => wgsl.split('fn main(')[1]!;
/** The post kernel's main, after checking that the kernel is valid WGSL. */
async function postMain(doc: EffectDef): Promise<string> {
  const { post } = generateLaneShaders(await resolved(doc));
  expect(sc.validateWgsl(post).message).toBeNull();
  return mainOf(post);
}

describe('lastLocalWriter', () => {
  const w = (id: string, name: string | null, enabled = true): StackWriter => ({
    id,
    enabled,
    outputs: name === null ? null : [{ name, type: 'float' }],
  });
  it('takes the last enabled writer and names the disabled ones', () => {
    expect(lastLocalWriter([w('a', 'x'), w('b', 'x'), w('c', 'y')], 'x')).toMatchObject({
      kind: 'found',
      module: 'b',
    });
    expect(lastLocalWriter([w('a', 'x'), w('b', 'x', false)], 'x')).toMatchObject({ module: 'a' });
    expect(lastLocalWriter([w('a', 'x', false), w('b', 'x', false)], 'x')).toEqual({
      kind: 'missing',
      disabled: ['a', 'b'],
    });
    expect(lastLocalWriter([], 'x')).toEqual({ kind: 'missing', disabled: [] });
  });
  it('is unknown only when an unresolved entry may be the last writer', () => {
    expect(lastLocalWriter([w('a', 'x'), w('b', null)], 'x').kind).toBe('unknown');
    expect(lastLocalWriter([w('b', null), w('a', 'x')], 'x').kind).toBe('found');
    expect(lastLocalWriter([{ ...w('b', null), declared: ['y'] }], 'x').kind).toBe('missing');
    expect(lastLocalWriter([w('b', null, false)], 'x').kind).toBe('missing');
  });
});

describe('Value and local.* in params', () => {
  it('writes local.<id>; {expr} and {bind} after it read the same variable', async () => {
    const main = await postMain(
      effect([
        value('gain', 2),
        value('fade', { expr: 'local.gain * (1.0 - particle.age01)' }),
        { id: 'turb', module: 'Turbulence', params: { strength: { expr: '2.0 * local.fade' } } },
        drag({ bind: 'local.fade' }),
      ]),
    );
    expect(main).toMatch(/let n_gain = blk_Value\(&pt, &ctx, P\(\d+u\)\);/);
    expect(main).toContain(
      'let n_fade = blk_Value(&pt, &ctx, xp_fade_value(&pt, &ctx, n_gain.value));',
    );
    expect(main).toContain('xp_turb_strength(&pt, &ctx, n_fade.value)');
    expect(main).toContain('blk_Drag(&pt, &ctx, (n_fade.value));');
  });

  it('works in initialize too, and reads what a built-in or a custom module wrote', async () => {
    const e = await resolved(
      effect(
        [file('w', 'wind.glsl'), drag({ expr: 'length(local.wind) + local.wind.y' })],
        [
          value('k', { expr: 'local.uv.x + (local.person ? local.depth : 0.0)' }),
          { id: 'life2', module: 'SetLifetime', params: { min: { bind: 'local.k' } } },
        ],
      ),
    );
    const s = generateLaneShaders(e);
    expect(sc.validateWgsl(s.spawn).message).toBeNull();
    expect(sc.validateWgsl(s.post).message).toBeNull();
    expect(mainOf(s.spawn)).toContain(
      'xp_k_value(&pt, &ctx, n_spawn.uv, n_spawn.person, n_spawn.depth)',
    );
    expect(mainOf(s.spawn)).toContain('(n_k.value)');
    expect(mainOf(s.post)).toContain('xp_drag_coefficient(&pt, &ctx, n_w.wind)');
    expect(e.update.find((m) => m.id === 'drag')!.block.reads).toContain('local.wind');
  });

  it('the last writer wins; an earlier read keeps the earlier writer', async () => {
    const main = await postMain(
      effect([
        value('gain', 1),
        value('a', { bind: 'local.gain' }),
        file('g', 'gain.glsl'),
        drag({ expr: 'local.gain' }),
      ]),
    );
    expect(main).toContain('let n_a = blk_Value(&pt, &ctx, (n_gain.value));');
    expect(main).toContain('xp_drag_coefficient(&pt, &ctx, n_g.gain)');
  });

  it('ids that are names of the generated source, GLSL or WGSL work', async () => {
    for (const id of ['value', 'time', 'mix', 'rr_out', 'loop', 'target', 'particle', 'a__1']) {
      const main = await postMain(
        effect([
          value(id, 1),
          drag({ expr: `mix(local.${id}, time, 0.5) + local.${id}` }),
          value('z', { bind: `local.${id}` }),
        ]),
      );
      expect(main, id).toContain(`xp_drag_coefficient(&pt, &ctx, n_${id}.value)`);
    }
  });

  it('a missing writer: an error with the param, and the column in an expression', async () => {
    const no = 'but no earlier update module writes it';
    expect(await errors(effect([drag({ expr: '1.0 + local.fade * local.gone' })]))).toEqual([
      `update.drag.coefficient:7: reads local.fade, ${no}`,
      `update.drag.coefficient:20: reads local.gone, ${no}`,
    ]);
    expect(await errors(effect([drag({ bind: 'local.fade' }), value('fade', 1)]))).toEqual([
      `update.drag.coefficient: reads local.fade, ${no}`, // written later only
    ]);
    // initialize locals do not reach update
    expect(await errors(effect([drag({ expr: 'local.uv.x' })]))).toEqual([
      `update.drag.coefficient:1: reads local.uv, ${no}`,
    ]);
    expect(
      await errors(effect([value('fade', 1, { enabled: false }), drag({ expr: 'local.fade' })])),
    ).toEqual([
      'update.drag.coefficient:1: reads local.fade, but no earlier enabled update module writes it (update.fade is disabled)',
    ]);
  });

  it('compile errors keep the column of the expression as written and say local.<name>', async () => {
    expect(await errors(effect([value('fade', 1), drag({ expr: 'local.fade * nope' })]))).toEqual([
      'update.drag.coefficient:14: Unknown variable: nope',
    ]);
    const vec = await errors(
      effect([file('w', 'wind.glsl'), drag({ expr: '1.0 + local.wind.q' })]),
    );
    expect(vec[0]).toMatch(/^update\.drag\.coefficient:\d+: /);
    expect(vec.join()).not.toContain('l_wind');
  });

  it('{bind} takes floats only', async () => {
    expect(await errors(effect([file('w', 'wind.glsl'), drag({ bind: 'local.wind' })]))).toEqual([
      'update.drag.coefficient: local.wind is vec3; {bind} reads a float (use {expr}, e.g. {"expr": "local.wind.x"})',
    ]);
  });

  it('a writer that does not compile is the only error', async () => {
    const e = await errors(
      effect([
        file('w', 'broken.glsl'),
        value('a', { expr: 'local.wind.x' }),
        drag({ bind: 'local.wind' }),
      ]),
    );
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/^update\.w: broken\.glsl:\d+: /);
    // a local it does not write is still reported
    expect(
      await errors(effect([file('w', 'broken.glsl'), drag({ expr: 'local.other' })])),
    ).toHaveLength(2);
    // a file that cannot be read
    expect(
      await errors(effect([file('w', 'gone.glsl'), drag({ expr: 'local.wind.x' })])),
    ).toHaveLength(1);
  });

  it('S3: nor is it reported again by a module file that reads its local', async () => {
    const r = file('r', 'reader.glsl');
    const e = await errors(effect([file('w', 'broken.glsl'), r]));
    expect(e, e.join('\n')).toHaveLength(1);
    expect(e[0]).toMatch(/^update\.w: broken\.glsl:\d+: /);
    expect(await errors(effect([file('w', 'wind.glsl'), r]))).toEqual([]);
    // really missing: said with the file's name
    expect(await errors(effect([r]))).toEqual([
      'update.r: reader.glsl reads local.wind, but no earlier update module writes it',
    ]);
    expect(await errors(effect([value('wind', 1), r]))).toEqual([
      'update.r: local.wind is float (written by update.wind), reader.glsl reads vec3',
    ]);
  });

  it('a disabled module that reads a local is not compiled, checked or emitted', async () => {
    const off = { enabled: false };
    const doc = effect([
      value('a', { expr: 'local.gone * nope' }, off),
      drag({ bind: 'local.gone' }, off),
    ]);
    const { result, compiled, loadErrors } = await check(doc);
    if (!result.ok) throw new Error(result.errors.join('\n'));
    expect(compiled).toEqual([]);
    expect(loadErrors).toEqual([]);
    const { post } = generateLaneShaders(result.effect);
    expect(sc.validateWgsl(post).message).toBeNull();
    expect(post).not.toContain('xp_a_value');
    // still bound: not a live param, and the slots do not move
    expect(laneParamSchema(result.effect).get('a.value')).toBeUndefined();
    expect(result.effect.update[0]!.slots['value']).toBeTypeOf('number');
  });
});

describe('Value: live param, range, slots', () => {
  it('a number is a live param and needs no compiler; only `range` makes it MIDI-bindable', () => {
    const doc = effect([value('gain', 1, { range: [0, 4] }), value('free', 100), value('none')]);
    expect(effectNeedsCompiler(doc)).toBe(false);
    const r = validateEffect(doc);
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const s = laneParamSchema(r.effect);
    expect(s.get('gain.value')).toMatchObject({ default: 1, min: 0, max: 4, midi: true });
    expect(s.get('free.value')).toMatchObject({ default: 100, midi: false });
    expect(s.get('free.value')).not.toHaveProperty('min');
    expect(s.get('none.value')).toMatchObject({ default: 0 });
    const over = filterLaneOverrides(r.effect, {
      params: { gain: { value: 5 }, free: { value: 5 } },
    });
    expect([...over.applied]).toEqual([['free.value', 5]]);
    expect(over.dropped[0]!.reason).toMatch(/out of range \[0, 4\]/);
  });

  it('checks `range` and the stage', () => {
    const errs = (doc: EffectDef) => {
      const r = validateEffect(doc);
      return r.ok ? [] : r.errors;
    };
    for (const range of [[1, 1], [2, 1], [0], [0, 1, 2], ['0', 1], [0, null], 3, null])
      expect(errs(effect([value('g', 1, { range })])), JSON.stringify(range)).toEqual([
        'update.g.range: expected [min, max] (two finite numbers, min < max)',
      ]);
    expect(errs(effect([value('g', 9, { range: [0, 4] })]))).toEqual([
      'update.g.params.value: 9 is out of range [0, 4]',
    ]);
    expect(errs(effect([value('g', undefined, { range: [2, 4] })]))).toEqual([]); // default 2
    expect(errs(effect([drag(1, { range: [0, 1] })]))).toEqual([
      'update.drag.range: only a Value module has a range',
    ]);
    const render = effect([]);
    render.render = [value('v', 1)];
    expect(errs(render)).toContain('render.v: Value can be in initialize or update, not in render');
  });

  it('more than 64 slots: an error with the count', () => {
    const base = validateEffect(effect([]));
    if (!base.ok) throw new Error(base.errors.join('\n'));
    const used = effectModules(base.effect).flatMap((m) => Object.keys(m.slots)).length;
    const fill = (n: number) =>
      validateEffect(effect(Array.from({ length: n - used }, (_, i) => value(`v${i}`, i))));
    expect(fill(64).ok).toBe(true);
    const over = fill(65);
    expect(over.ok ? [] : over.errors).toEqual(['params: 65 param slots used, at most 64']);
  });

  it('two entities hold different values; a change keeps the lane revision', () => {
    const def = effect([value('gain', 1), drag({ bind: 'local.gain' })]);
    const l = createVfxLayer({
      log: { info() {}, warn() {} },
      instances: [
        { id: 'a', def },
        { id: 'b', def, params: { gain: { value: 3 } } },
      ],
    });
    const slotValue = (id: string) => {
      const e = l.lanes.find((x) => x.ctl.id === id)!.ctl.effect;
      return e.paramValues[e.update.find((m) => m.id === 'gain')!.slots['value']!];
    };
    expect([slotValue('a'), slotValue('b')]).toEqual([1, 3]);
    const before = [rebuildStateVfxLayer(l, 'a'), l.lanes.map((x) => x.revision)];
    setParam(paramsVfxLayer(l, 'a'), 'gain.value', 2.5);
    expect(getParam(paramsVfxLayer(l, 'a'), 'gain.value')).toBe(2.5);
    expect([slotValue('a'), slotValue('b')]).toEqual([2.5, 3]);
    expect([rebuildStateVfxLayer(l, 'a'), l.lanes.map((x) => x.revision)]).toEqual(before);
  });
});

describe('vfx.blocks', () => {
  it('describes Value in both stages and the rules for local.*', () => {
    const info = vfxBlocksInfo();
    const values = info.modules.filter((m) => m.module === 'Value');
    expect(values.map((m) => m.stage)).toEqual(['initialize', 'update']);
    for (const m of values) {
      expect(m.writes).toEqual(['local.<id>']);
      expect(m.outputs).toEqual([{ name: '<id>', type: 'float' }]);
      expect(m.params.map((p) => p.name)).toEqual(['value']);
      expect(m.doc).toContain('range');
    }
    const rules = info.constraints.map((c) => c.rule);
    expect(rules).toEqual(expect.arrayContaining(['params.local', 'value.module', 'value.range']));
  });
});
