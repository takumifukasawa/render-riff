/** G3-0: `enabled?: boolean` on stack modules (default true). */
import { describe, expect, it } from 'vitest';
import { BLOCKS, type BlockDef } from './blocks';
import { generateLaneShaders } from './codegen';
import { vfxBlocksInfo } from './effect-api';
import { BUILTIN_EFFECT_LIST, POINT_CLOUD, TRAILS } from './effects';
import { laneParamSchema } from './lane-params';
import {
  effectModules,
  resolveEffect,
  validateEffect,
  type EffectDef,
  type EffectModule,
} from './schema';

const clone = (d: EffectDef = POINT_CLOUD): EffectDef => JSON.parse(JSON.stringify(d)) as EffectDef;
const errorsOf = (v: unknown, blocks?: ReadonlyMap<string, BlockDef>): string[] => {
  const r = validateEffect(v, blocks);
  return r.ok ? [] : r.errors;
};
const find = (d: EffectDef, id: string): EffectModule =>
  [...d.emitter, ...d.initialize, ...d.update, ...d.render].find((m) => m.id === id)!;
const off = (d: EffectDef, id: string): EffectDef => {
  find(d, id).enabled = false;
  return d;
};

/** A custom update module writing local.w, and one reading it. */
const WRITER: BlockDef = {
  ...BLOCKS.get('Drag')!,
  id: 'WritesW',
  outputs: [{ name: 'w', type: 'float' }],
};
const READER: BlockDef = {
  ...BLOCKS.get('Drag')!,
  id: 'ReadsW',
  reads: ['local.w'],
  inputs: [{ name: 'w', type: 'float' }],
};
const BLOCKS_W = new Map([...BLOCKS, [WRITER.id, WRITER], [READER.id, READER]]);

describe('G3-0: enabled on stack modules', () => {
  it('defaults to true; a non-boolean is an error naming the module', () => {
    const r = validateEffect(clone());
    expect(r.ok && effectModules(r.effect).every((m) => m.enabled)).toBe(true);
    const bad = clone();
    (find(bad, 'size') as unknown as Record<string, unknown>)['enabled'] = 'no';
    expect(errorsOf(bad)).toContainEqual('initialize.size.enabled: expected a boolean');
  });

  it('a disabled module keeps validation, slots and params, and is marked disabled', () => {
    const on = resolveEffect(clone());
    const r = validateEffect(off(clone(), 'size'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const size = r.effect.initialize.find((m) => m.id === 'size')!;
    expect(size.enabled).toBe(false);
    const slotsOf = (e: typeof on) => effectModules(e).map((m) => [m.id, m.slots, m.values]);
    expect(slotsOf(r.effect)).toEqual(slotsOf(on));
    expect(Array.from(r.effect.paramValues)).toEqual(Array.from(on.paramValues));
    // params of a disabled module are still validated
    const badParam = off(clone(), 'size');
    find(badParam, 'size').params = { size: -5 };
    expect(errorsOf(badParam)).toContainEqual(
      expect.stringMatching(/^initialize\.size\.params\.size: -5 is out of range/),
    );
  });

  it('emits no call for a disabled module but keeps its function declaration', () => {
    const on = generateLaneShaders(resolveEffect(clone()));
    const g = generateLaneShaders(resolveEffect(off(clone(), 'size')));
    expect(on.spawn).toMatch(/blk_SetSize\(&pt, &ctx/);
    expect(g.spawn).not.toMatch(/blk_SetSize\(&pt, &ctx/);
    expect(g.spawn).toMatch(/fn blk_SetSize\(/);
    // the update stack too (trails: Drag in update)
    const t = generateLaneShaders(resolveEffect(off(clone(TRAILS), 'drag')));
    expect(t.post).not.toMatch(/blk_Drag\(&pt, &ctx/);
    expect(t.post).toMatch(/fn blk_Drag\(/);
    expect(t.shared).toEqual(generateLaneShaders(resolveEffect(clone(TRAILS))).shared);
  });

  it('the 4 built-ins generate the same WGSL with enabled: true written out', () => {
    for (const def of BUILTIN_EFFECT_LIST) {
      const explicit = clone(def);
      for (const s of ['emitter', 'initialize', 'update', 'render'] as const)
        for (const m of explicit[s]) m.enabled = true;
      expect(generateLaneShaders(resolveEffect(explicit)), def.id).toEqual(
        generateLaneShaders(resolveEffect(def)),
      );
    }
  });

  it('laneParamSchema ids are identical when a module is turned off', () => {
    const ids = (d: EffectDef) => laneParamSchema(resolveEffect(d)).params.map((p) => p.id);
    expect(ids(off(clone(), 'size'))).toEqual(ids(clone()));
    expect(ids(off(clone(TRAILS), 'turb'))).toEqual(ids(clone(TRAILS)));
  });

  it('emitter / render / the first initialize module cannot be disabled', () => {
    expect(errorsOf(off(clone(), 'spawnRate'))).toContainEqual(
      'emitter.spawnRate: the emitter module cannot be disabled',
    );
    expect(errorsOf(off(clone(), 'out'))).toContainEqual(
      'render.out: the render module cannot be disabled',
    );
    expect(errorsOf(off(clone(), 'spawn'))).toContainEqual(
      'initialize.spawn: the first initialize module (the spawn position source) cannot be disabled',
    );
  });

  it('kills count enabled modules only: disabling the only one is an error with its id', () => {
    expect(errorsOf(off(clone(), 'age'))).toContainEqual(
      'update: exactly one AgeAndKill (kills) module is required (got none; disabled: update.age)',
    );
    const two = clone();
    two.update.push({ id: 'age2', module: 'AgeAndKill', enabled: false });
    expect(errorsOf(two)).toEqual([]);
  });

  it('local.*: a reader of a disabled writer is an error with the module ids', () => {
    const d = clone();
    d.update.unshift({ id: 'wr', module: 'WritesW' }, { id: 'rd', module: 'ReadsW' });
    expect(errorsOf(d, BLOCKS_W)).toEqual([]);
    find(d, 'wr').enabled = false;
    expect(errorsOf(d, BLOCKS_W)).toContainEqual(
      'update.rd: ReadsW reads local.w, but no earlier enabled update module writes it (update.wr is disabled)',
    );
    // a disabled reader is not checked; an enabled earlier writer still serves a later reader
    find(d, 'rd').enabled = false;
    expect(errorsOf(d, BLOCKS_W)).toEqual([]);
    const two = clone();
    two.update.unshift(
      { id: 'wr1', module: 'WritesW' },
      { id: 'wr2', module: 'WritesW', enabled: false },
      { id: 'rd', module: 'ReadsW' },
    );
    const r = validateEffect(two, BLOCKS_W);
    expect(r.ok && r.effect.locals.get('rd.w')).toEqual({ module: 'wr1', port: 'w' });
  });

  it('trails rules count enabled modules only', () => {
    expect(errorsOf(clone(TRAILS))).toEqual([]);
    expect(errorsOf(off(clone(TRAILS), 'strip'))).toContainEqual(
      'initialize: exactly one AllocStrip module is required (got none; disabled: initialize.strip)',
    );
    expect(errorsOf(off(clone(TRAILS), 'emit'))).toContainEqual(
      'update: exactly one EmitTrailEvents module is required (got none; disabled: update.emit)',
    );
    // a disabled module after AllocStrip emits no call, so AllocStrip is still the last one run
    const after = clone(TRAILS);
    after.initialize.push({ id: 'size2', module: 'SetSize', enabled: false });
    expect(errorsOf(after)).toEqual([]);
  });

  it('vfx.blocks lists the enabled rule', () => {
    const rule = vfxBlocksInfo().constraints.find((c) => c.rule === 'module.enabled');
    expect(rule?.text).toMatch(/enabled/);
    expect(rule?.text).toMatch(/kills/);
  });
});
