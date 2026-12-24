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
  curveDataValue,
  declaredMeshParam,
  effectiveTimeline,
  resolveMaterialValues,
  setTimelineStackLayers,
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
  registry.materials = { revision: () => revision, of: (id) => byId[id] ?? UNKNOWN };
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

  it('declaredMeshParam: the declaration of a param, not of a built-in value', () => {
    const at = (name: string) =>
      declaredMeshParam(mesh({ material: 'a' }), ['params', name], registry);
    expect(at('tint')).toMatchObject({ type: 'vec3', size: 3 });
    expect(at('roughness')).toBeUndefined();
  });

  it('a curve value of an int param is rounded; others are not', () => {
    const at = (name: string, v: number) =>
      curveDataValue(mesh({ material: 'a' }), ['params', name], v, registry);
    expect(at('count', 2.999)).toBe(3);
    expect(at('count', 2.4)).toBe(2);
    expect(at('width', 2.4)).toBe(2.4);
  });
});

describe('script writes', () => {
  const { registry } = setup({ a: answer({}) });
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

  it('a declared param takes its own shape only', () => {
    expect(write('tint', [1, 2, 3])).toEqual({ params: { tint: [1, 2, 3] } });
    expect(write('flip', false)).toEqual({ params: { flip: false } });
    expect(() => write('tint', [1, 2])).toThrow(/params\.tint: must be 3 finite numbers/);
    expect(() => write('tint', 1)).toThrow(/3 finite numbers/);
    expect(() => write('width', [1])).toThrow(/a finite number/);
    expect(() => write('flip', 1)).toThrow(/a boolean/);
  });

  it('the declared shape wins over a stored value that does not fit it', () => {
    const item = mesh({ material: 'a', params: { tint: 1, roughness: 0.2 } });
    expect(writableData(item, registry)['params']).toMatchObject({
      tint: [1, 0.5, 0],
      roughness: 0.2,
      width: 0.1,
    });
    expect(writableData({ type: 'light', data: {} }, registry)).toEqual({});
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
});
