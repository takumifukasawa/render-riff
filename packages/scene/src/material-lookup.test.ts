// M2b-3: what a mesh does not store comes from its material file: the timeline's base, the shape of
// a script write, the change of a material while a layer holds.
import { describe, expect, it } from 'vitest';
import {
  applyTimelineOutput,
  bindTimelineLayer,
  createOverrides,
  createSceneRegistry,
  createTimelineLayer,
  createTimelineStack,
  declaredMaterialParam,
  drivenDataValue,
  effective,
  effectiveEntity,
  effectiveTimeline,
  resolveMaterialValues,
  setTimelineStackLayers,
  shownDataValue,
  timelineStackRevision,
  unstoredDataValue,
  writableData,
  writeOverride,
  type MaterialAnswer,
  type MaterialDeclaration,
  type MaterialParam,
  type SceneRegistry,
} from './index';
import { registerTestComponentTypes, rot, testEntity } from './test-builders';

registerTestComponentTypes('nested');

const param = (
  p: Partial<MaterialParam> & Pick<MaterialParam, 'name' | 'type'>,
): MaterialParam => ({
  default: [0],
  min: null,
  max: null,
  unit: null,
  doc: '',
  offset: 0,
  size: 1,
  ...p,
});
const DECLARED: MaterialDeclaration = {
  doc: null,
  params: [
    param({ name: 'tint', type: 'vec3', default: [1, 0.5, 0], size: 3 }),
    param({ name: 'width', type: 'float', default: [0.1] }),
    param({ name: 'count', type: 'int', default: [3] }),
    param({ name: 'flip', type: 'bool', default: [1] }),
  ],
};
const answer = (
  values: Record<string, unknown>,
  declaration: MaterialDeclaration | null | undefined = DECLARED,
): MaterialAnswer => ({ values: resolveMaterialValues(values, declaration), declaration });
const UNKNOWN: MaterialAnswer = { values: null, declaration: null };

function setup(byId: Record<string, MaterialAnswer>) {
  const registry: SceneRegistry = createSceneRegistry();
  let revision = 0;
  registry.materials = {
    revision: () => revision,
    declarations: () => revision,
    of: (id) => byId[id] ?? UNKNOWN,
  };
  return {
    registry,
    change: (id: string, a: MaterialAnswer) => {
      byId[id] = a;
      revision++;
    },
  };
}
const mesh = (data: Record<string, unknown> = {}) =>
  ({ id: 'm1', type: 'mesh', data: { kind: 'cube', ...data } }) as never as {
    id: string;
    type: string;
    data: never;
  };

describe('unstoredDataValue', () => {
  const { registry } = setup({
    a: answer({ color: [1, 0, 0], roughness: 0.3, tint: [2, 3, 4] }),
    default: answer({ metallic: 1 }, undefined),
  });
  const of = (data: Record<string, unknown>, ...keys: string[]) =>
    unstoredDataValue(mesh(data), keys, registry);

  it('file value over declared default over the built-in value', () => {
    const a = { material: 'a' };
    expect(of(a, 'color')).toEqual([1, 0, 0]);
    expect(of(a, 'params', 'roughness')).toBe(0.3);
    expect(of(a, 'params', 'metallic')).toBe(0);
    expect(of(a, 'params', 'emissiveIntensity')).toBe(1);
    expect(of(a, 'params', 'tint')).toEqual([2, 3, 4]);
    expect(of(a, 'params', 'width')).toBe(0.1);
    expect(of(a, 'params', 'flip')).toBe(true);
    expect(of(a, 'params', 'nope')).toBeUndefined();
    expect(of(a, 'params', 'color')).toBeUndefined();
    expect(of(a, 'tint')).toBeUndefined();
  });

  it('a mesh that names none has the default material; an unknown one, or no lookup: built-in', () => {
    expect(of({}, 'params', 'metallic')).toBe(1);
    expect(of({ material: 'x' }, 'params', 'metallic')).toBe(0);
    expect(of({ material: 'x' }, 'params', 'tint')).toBeUndefined();
    const bare = createSceneRegistry();
    expect(unstoredDataValue(mesh({ material: 'a' }), ['params', 'roughness'], bare)).toBe(0.5);
    expect(unstoredDataValue({ type: 'light', data: {} }, ['color'], registry)).toBeUndefined();
  });

  it('F4R: shownDataValue: the stored value if the material takes it', () => {
    const shown = (params: Record<string, unknown>, name: string, id = 'a') =>
      shownDataValue(mesh({ material: id, params }), ['params', name], registry);
    expect(shown({ tint: [1, 1, 1] }, 'tint')).toEqual([1, 1, 1]);
    // stored for another material: another type, out of range, not declared
    expect(shown({ tint: [1, 1, 1, 1] }, 'tint')).toEqual([2, 3, 4]);
    expect(shown({ width: [1, 2] }, 'width')).toBe(0.1);
    expect(shown({ roughness: 7 }, 'roughness')).toBe(0.3);
    expect(shown({ nope: 1 }, 'nope')).toBeUndefined();
    expect(shown({ toString: 1 }, 'valueOf')).toBeUndefined();
    // not judged while the material is not known
    expect(shown({ tint: 1 }, 'tint', 'x')).toBe(1);
    expect(shownDataValue(mesh({ material: 'a', color: 'red' }), ['color'], registry)).toEqual([
      1, 0, 0,
    ]);
    const light = { type: 'light', data: { a: { b: 2 } } } as never;
    expect(shownDataValue(light, ['a', 'b'], registry)).toBe(2);
    expect(shownDataValue(light, ['a', 'c'], registry)).toBeUndefined();
  });

  it('declaredMaterialParam: the declaration of a param, not of a built-in value', () => {
    const at = (name: string) =>
      declaredMaterialParam(mesh({ material: 'a' }), ['params', name], registry);
    expect(at('tint')).toMatchObject({ type: 'vec3', size: 3 });
    expect(at('roughness')).toBeUndefined();
  });

  it('F4R: a driven number goes to the nearest value the field takes, each channel by itself', () => {
    const { registry } = setup({
      a: answer(
        {},
        {
          doc: null,
          params: [
            ...DECLARED.params.filter((p) => p.name !== 'count' && p.name !== 'tint'),
            param({ name: 'count', type: 'int', default: [3], min: 0.5, max: 4.5 }),
            param({ name: 'tint', type: 'vec3', default: [0, 0, 0], size: 3, min: -1, max: 2 }),
            param({ name: 'odd', type: 'float', min: 2, max: 1 }),
          ],
        },
      ),
    });
    const at = (v: unknown, ...keys: string[]) =>
      drivenDataValue(mesh({ material: 'a' }), keys, v, registry);
    expect(at(2.999, 'params', 'count')).toBe(3);
    expect([0, 9].map((v) => at(v, 'params', 'count'))).toEqual([1, 4]);
    expect(at(2.4, 'params', 'width')).toBe(2.4);
    expect(at([-3, 1.5, 3], 'params', 'tint')).toEqual([-1, 1.5, 2]);
    expect([-0.1, 0.4, 1.02].map((v) => at(v, 'params', 'roughness'))).toEqual([0, 0.4, 1]);
    expect(at([-0.01, 7, 0], 'params', 'emissive')).toEqual([0, 7, 0]);
    expect([-1, 2.5, 12].map((v) => at(v, 'params', 'emissiveIntensity'))).toEqual([0, 2.5, 10]);
    expect(at([-1, 0.5, 3], 'color')).toEqual([0, 0.5, 1]);
    // not for a number that is none, a range that is none, another type, another component
    expect(at(NaN, 'params', 'roughness')).toBeNaN();
    expect(at([Infinity, 2, 0], 'color')).toEqual([Infinity, 1, 0]);
    expect(at(5, 'params', 'odd')).toBe(5);
    expect(at(true, 'params', 'flip')).toBe(true);
    expect(at(7, 'params', 'nope')).toBe(7);
    expect(at('a', 'material')).toBe('a');
    expect(drivenDataValue({ type: 'light', data: {} }, ['color'], [2, 2, 2], registry)).toEqual([
      2, 2, 2,
    ]);
  });
});

describe('script writes', () => {
  const { registry, change } = setup({ a: answer({}) });
  const e = testEntity({
    id: 'b',
    name: 'b',
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components: [mesh({ material: 'a' })],
  });
  registry.components.set('mesh', { id: 'mesh', kinds: [] } as never);
  const write = (name: string, value: unknown) => {
    const o = createOverrides();
    writeOverride(
      o,
      'i1',
      e,
      ['components', 'm1', 'data', 'params', name],
      value,
      undefined,
      registry,
    );
    return o.patch['b']!.components!['m1']!.data;
  };

  it('F4R: a value that does not fit the declared param is stored; the packer drops it', () => {
    // (it must not stop the script when the declaration changes under it)
    expect(write('tint', [1, 2, 3])).toEqual({ params: { tint: [1, 2, 3] } });
    expect(write('tint', [1, 2])).toEqual({ params: { tint: [1, 2] } });
    expect(write('tint', 1)).toEqual({ params: { tint: 1 } });
    expect(write('width', [1])).toEqual({ params: { width: [1] } });
    expect(write('flip', 1)).toEqual({ params: { flip: 1 } });
    // never a value of any param
    for (const v of [NaN, Infinity, [1, NaN], {}, null])
      expect(() => write('width', v)).toThrow(/params/);
    // the built-in values keep their shape: no material changes it
    expect(() => write('roughness', [1])).toThrow(/a finite number/);
    expect(() => write('emissive', 1)).toThrow(/3 finite numbers/);
  });

  it('F4R: nor does the shape of a stored value count', () => {
    const item = mesh({ material: 'a', params: { tint: 1, roughness: 0.2 } });
    expect(writableData(item)).toMatchObject({
      color: [0.8, 0.8, 0.8],
      params: { roughness: 0.5, metallic: 0, emissive: [0, 0, 0] },
    });
    expect(writableData(item)['params']).not.toHaveProperty('tint');
    expect(writableData({ type: 'light', data: {} })).toEqual({});
  });

  it('F4R: what is drawn is in range: a script value is clamped, a stored one is not', () => {
    const ranged = (max: number) =>
      answer({}, { doc: null, params: [param({ name: 'width', type: 'float', min: 0, max })] });
    change('a', ranged(1));
    const stored = {
      ...e,
      components: [mesh({ material: 'a', params: { metallic: 7, roughness: 0.3 } })],
    };
    const o = createOverrides();
    const set = (name: string, v: unknown) =>
      writeOverride(
        o,
        'i1',
        stored,
        ['components', 'm1', 'data', 'params', name],
        v,
        undefined,
        registry,
      );
    set('roughness', 1.02);
    set('width', 5);
    const scene = { version: 8, entities: [stored] } as never;
    const params = () =>
      effective(scene, o.patch, registry).entities[0]!.components[0]!.data['params'];
    expect(params()).toEqual({ metallic: 7, roughness: 1, width: 1 });
    expect(effectiveEntity(stored, o.patch, registry).components[0]!.data['params']).toEqual(
      params(),
    );
    // the range is the material's of now
    change('a', ranged(3));
    expect(params()).toMatchObject({ width: 3 });
    expect(o.patch['b']!.components!['m1']!.data).toEqual({
      params: { roughness: 1.02, width: 5 },
    });
    change('a', answer({}));
  });
});

describe('the timeline layer', () => {
  it('composes over the material, and a change of it shows without a new bind', () => {
    const { registry, change } = setup({ a: answer({ tint: [2, 3, 4], count: 1 }) });
    const e = testEntity({
      id: 'e',
      name: 'e',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'empty',
      data: {},
      components: [mesh({ material: 'a' })],
    });
    const scene = { version: 8, entities: [e] } as never;
    const field = (name: string, size: number, tuple: boolean) => ({
      target: 'entity' as const,
      entity: 'e',
      field: `components.m1.data.params.${name}`,
      path: ['components', 'm1', 'data', 'params', name],
      tuple,
      size,
    });
    const layer = createTimelineLayer();
    const stack = createTimelineStack();
    setTimelineStackLayers(stack, [layer]);
    bindTimelineLayer(layer, {
      fields: [field('tint', 3, true), field('count', 1, false)],
      activations: [],
    });
    const values = (numbers: number[], written: number[], weight = 1) => ({
      numbers,
      written,
      weights: numbers.map(() => weight),
      values: numbers.map(() => null),
    });
    applyTimelineOutput(layer, {
      fields: [values([0, 9, 0], [0, 1, 0]), values([4], [1], 0.5)],
      activations: [],
      changedFields: [0, 1],
      changedFieldCount: 2,
      changedActivations: [],
      changedActivationCount: 0,
    });
    const params = () =>
      effectiveTimeline(scene, layer, registry).entities[0]!.components.find((c) => c.id === 'm1')!
        .data['params'];
    // count: 1 + (4 - 1) * 0.5 = 2.5
    expect(params()).toEqual({ tint: [2, 9, 4], count: 3 });
    const before = timelineStackRevision(stack, registry);
    change('a', answer({ tint: [7, 7, 7] }));
    expect(timelineStackRevision(stack, registry)).not.toBe(before);
    expect(params()).toEqual({ tint: [7, 9, 7], count: 4 });
  });

  it('F4R: a stored value of another type does not shape what a curve writes', () => {
    const { registry } = setup({ a: answer({ tint: [2, 3, 4] }) });
    const e = testEntity({
      id: 'e',
      name: 'e',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'empty',
      data: {},
      components: [mesh({ material: 'a', params: { tint: [1, 1, 1, 1] } })],
    });
    const layer = createTimelineLayer();
    const path = ['components', 'm1', 'data', 'params', 'tint'];
    bindTimelineLayer(layer, {
      fields: [
        {
          target: 'entity' as const,
          entity: 'e',
          field: path.join('.'),
          path,
          tuple: true,
          size: 3,
        },
      ],
      activations: [],
    });
    applyTimelineOutput(layer, {
      fields: [
        { numbers: [9, 0, 0], written: [1, 0, 0], weights: [1, 1, 1], values: [null, null, null] },
      ],
      activations: [],
      changedFields: [0],
      changedFieldCount: 1,
      changedActivations: [],
      changedActivationCount: 0,
    });
    const out = effectiveTimeline({ version: 8, entities: [e] } as never, layer, registry);
    expect(out.entities[0]!.components.find((c) => c.id === 'm1')!.data['params']).toEqual({
      tint: [9, 3, 4],
    });
  });

  it('F4R: a curve past the range stops at it', () => {
    const { registry } = setup({ a: answer({ roughness: 0.3, emissive: [5, 5, 5] }) });
    const e = testEntity({
      id: 'e',
      name: 'e',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'empty',
      data: {},
      components: [mesh({ material: 'a' })],
    });
    const at = (name: string, tuple: boolean, size: number) => ({
      target: 'entity' as const,
      entity: 'e',
      field: `components.m1.data.params.${name}`,
      path: ['components', 'm1', 'data', 'params', name],
      tuple,
      size,
    });
    const layer = createTimelineLayer();
    bindTimelineLayer(layer, {
      fields: [at('roughness', false, 1), at('emissive', true, 3)],
      activations: [],
    });
    const f = (numbers: number[], written: number[]) => ({
      numbers,
      written,
      weights: numbers.map(() => 1),
      values: numbers.map(() => null),
    });
    applyTimelineOutput(layer, {
      fields: [f([1.02], [1]), f([-0.01, 0, 0], [1, 0, 0])],
      activations: [],
      changedFields: [0, 1],
      changedFieldCount: 2,
      changedActivations: [],
      changedActivationCount: 0,
    });
    const scene = { version: 8, entities: [e] } as never;
    expect(
      effectiveTimeline(scene, layer, registry).entities[0]!.components.find((c) => c.id === 'm1')!
        .data['params'],
    ).toEqual({ roughness: 1, emissive: [0, 5, 5] });
  });
});
