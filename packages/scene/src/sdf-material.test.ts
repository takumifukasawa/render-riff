// M4S: `sdf.data.material` / `params` / `color`: as a mesh's, except that an SDF object without a
// material has none (V5), and the colour that goes with the first material (V6).
import { describe, expect, it } from 'vitest';
import {
  applySceneOps,
  BUILTIN_MESH_MATERIAL,
  componentDataProblem,
  componentDefaultData,
  createOverrides,
  createSceneRegistry,
  DEFAULT_SDF_COLOR,
  drivenDataValue,
  effective,
  entitiesOfMaterial,
  materialAnswerOf,
  materialIdOf,
  materialIdOfEntity,
  materialRefOf,
  resolveMaterialValues,
  sceneMaterialIds,
  sceneRegistry,
  shownDataValue,
  unstoredDataValue,
  validateScene,
  withMaterialColors,
  writeOverride,
  type Entity,
  type JsonObject,
  type MaterialAnswer,
  type Scene,
  type SceneOp,
} from './index';
import { testEntity } from './test-builders';

const SHAPE = { map: 'sphere.glsl', size: [1, 1, 1] };
const sdf = (id: string, data: JsonObject = {}): Entity =>
  testEntity({ id, name: id, role: 'sdf', data: { ...SHAPE, ...data } });
const mesh = (id: string, data: JsonObject = {}): Entity =>
  testEntity({ id, name: id, role: 'mesh', sub: 'cube', data });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const problem = (data: JsonObject) =>
  componentDataProblem(sceneRegistry.components.get('sdf')!, { ...SHAPE, ...data });

describe('sdf.data', () => {
  it('takes a material, params and a colour, each optional, with the checks of a mesh', () => {
    expect(componentDefaultData(sceneRegistry, 'sdf')).not.toHaveProperty('color');
    for (const ok of [{}, { color: [1, 0, 0] }, { material: 'a', params: { width: 2, on: true } }])
      expect(problem(ok)).toBeNull();
    expect(problem({ material: 'a/b' })).toMatch(/material/);
    expect(problem({ params: { width: 'x' } })).toMatch(/params/);
    expect(problem({ color: [1, 2] })).toMatch(/color/);
  });

  it('V5: without a material it has none; a mesh has `default`', () => {
    expect(materialIdOf('sdf', {})).toBeUndefined();
    expect(materialIdOf('sdf', { material: 'a' })).toBe('a');
    expect(materialIdOf('mesh', {})).toBe('default');
    expect(materialIdOf('light', { material: 'a' })).toBeUndefined();
    const all = [sdf('s'), sdf('t', { material: 'a' }), sdf('u', { material: 'default' })];
    expect(all.map(materialIdOfEntity)).toEqual([undefined, 'a', 'default']);
    expect(all.map(materialRefOf)).toEqual([undefined, 'a', 'default']);
    expect(sceneMaterialIds(all.slice(0, 2))).toEqual(['a']);
    expect(entitiesOfMaterial([...all, mesh('m')], 'default').map((e) => e.id)).toEqual(['u', 'm']);
  });

  it('counts for the limit of material files, together with the meshes', () => {
    const full = Array.from({ length: 16 }, (_, i) => mesh(`e${i}`, { material: `m${i}` }));
    expect(validateScene(scene(...full, sdf('s', { material: 'm0' }))).ok).toBe(true);
    const r = validateScene(scene(...full, sdf('s', { material: 'one-more' })));
    expect(!r.ok && r.problem).toMatch(/entity s: too many material files/);
  });
});

describe('the values an SDF object does not store', () => {
  const registry = createSceneRegistry();
  const answers: Record<string, MaterialAnswer> = {
    red: {
      values: resolveMaterialValues({ color: [1, 0, 0], roughness: 0.2 }),
      declaration: undefined,
    },
    default: { values: resolveMaterialValues({ color: [0, 0, 1] }), declaration: undefined },
  };
  registry.materials = {
    ...{ revision: () => 0, declarations: () => 0 },
    of: (id) => answers[id] ?? { values: null, declaration: null },
  };
  const item = (data: JsonObject) => ({ type: 'sdf', data });

  it('are the material values; without a material the built-in ones in its own colour', () => {
    const base = (data: JsonObject, ...keys: string[]) =>
      unstoredDataValue(item(data), keys, registry);
    expect(base({}, 'color')).toEqual(DEFAULT_SDF_COLOR);
    expect(base({}, 'params', 'roughness')).toBe(BUILTIN_MESH_MATERIAL.roughness);
    expect(base({ material: 'red' }, 'color')).toEqual([1, 0, 0]);
    expect(base({ material: 'red' }, 'params', 'roughness')).toBe(0.2);
    expect(base({ material: 'red' }, 'size')).toBeUndefined();
    expect(shownDataValue(item({ color: [0, 1, 0] }), ['color'], registry)).toEqual([0, 1, 0]);
    expect(drivenDataValue(item({}), ['params', 'roughness'], 3, registry)).toBe(1);
    expect(materialAnswerOf(item({}), registry.materials!.of)?.values).toEqual({
      color: DEFAULT_SDF_COLOR,
    });
  });

  it('a script writes one that is not stored, and a material', () => {
    const o = createOverrides();
    const s = scene(sdf('s'));
    const id = s.entities[0]!.components[0]!.id;
    const at = (key: string, ...keys: string[]) =>
      ['components', id, 'data', key, ...keys] as const;
    writeOverride(o, 'x', s.entities[0]!, at('params', 'roughness'), 0.7);
    writeOverride(o, 'x', s.entities[0]!, at('material'), 'red');
    const drawn = effective(s, o.patch).entities[0]!;
    expect(drawn.components[0]!.data).toMatchObject({
      material: 'red',
      params: { roughness: 0.7 },
    });
  });
});

describe('withMaterialColors (V6)', () => {
  const plain = [...DEFAULT_SDF_COLOR];
  const s = scene(
    sdf('old', { color: plain }),
    sdf('own', { color: [1, 0, 0] }),
    sdf('has', { color: plain, material: 'a' }),
    mesh('mesh', { color: plain }),
  );
  const cid = (id: string) => s.entities.find((e) => e.id === id)!.components[0]!.id;
  const set = (id: string, key: string, value: unknown): SceneOp => ({
    ...{ op: 'set', id, path: ['components', cid(id), 'data', key], value },
  });
  const colors = (ops: readonly SceneOp[]) =>
    applySceneOps(s, ops).scene.entities.map((e) => e.components[0]!.data['color']);

  it('takes the default colour off with the first material only', () => {
    const ops = ['old', 'own', 'has', 'mesh'].map((id) => set(id, 'material', 'b'));
    const all = withMaterialColors(s, ops);
    expect(all).toHaveLength(5);
    expect(colors(all)).toEqual([undefined, [1, 0, 0], plain, plain]);
    // one undo step brings it back
    const { scene: next, inverse } = applySceneOps(s, all);
    expect(applySceneOps(next, inverse).scene.entities).toEqual(s.entities);
  });

  it('by index too; a colour the same edit writes stays', () => {
    const byIndex: SceneOp = {
      ...set('old', 'material', 'b'),
      path: ['components', 0, 'data', 'material'],
    } as SceneOp;
    expect(colors(withMaterialColors(s, [byIndex]))[0]).toBeUndefined();
    const both = [set('old', 'color', plain), set('old', 'material', 'b')];
    expect(withMaterialColors(s, both)).toBe(both);
    const other = [set('old', 'size', [2, 2, 2]), set('old', 'material', 'b')];
    expect(withMaterialColors(s, other)).toHaveLength(3);
  });

  it('leaves everything else as it is', () => {
    const ops: SceneOp[] = [
      { op: 'remove', id: 'own' },
      { op: 'set', id: 'old', path: ['components', cid('old'), 'data', 'material'] },
      { op: 'set', id: 'nobody', path: ['components', 'x', 'data', 'material'], value: 'b' },
    ];
    expect(withMaterialColors(s, ops)).toBe(ops);
  });
});
