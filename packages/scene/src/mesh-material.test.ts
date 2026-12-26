// M1b: a mesh's material values: which one wins, what is skipped, and what the scene file accepts.
import { describe, expect, it } from 'vitest';
import {
  applySceneOp,
  checkMaterialValues,
  BUILTIN_MESH_MATERIAL,
  componentDefaultData,
  componentDataProblem,
  DEFAULT_CUBE_COLOR,
  drivenDataValue,
  meshParamProblem,
  resolveMaterialValues,
  resolveMeshMaterial,
  sceneRegistry,
  switchedKindData,
  type DroppedMeshParam,
  type JsonObject,
  type Scene,
} from './index';
import { roleDataOf, rolePathOf, rot, testEntity } from './test-builders';

const mesh = (data: JsonObject) =>
  testEntity({
    id: 'm',
    name: 'm',
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data,
    components: [],
  });
const problem = (data: JsonObject) =>
  componentDataProblem(sceneRegistry.components.get('mesh')!, { kind: 'cube', ...data });

describe('resolveMeshMaterial', () => {
  it('built-in < material < entity, value by value', () => {
    expect(resolveMeshMaterial({})).toEqual(BUILTIN_MESH_MATERIAL);
    expect(BUILTIN_MESH_MATERIAL.color).toEqual(DEFAULT_CUBE_COLOR);
    const material = { color: [1, 0, 0] as [number, number, number], roughness: 0.2 };
    expect(resolveMeshMaterial({}, material)).toEqual({
      color: [1, 0, 0],
      roughness: 0.2,
      metallic: 0,
      emissive: [0, 0, 0],
      emissiveIntensity: 1,
      uvScale: [1, 1],
    });
    expect(
      resolveMeshMaterial(
        { color: [0, 1, 0], params: { roughness: 0.9, emissive: [4, 0, 0] } },
        material,
      ),
    ).toEqual({
      color: [0, 1, 0],
      roughness: 0.9,
      metallic: 0,
      emissive: [4, 0, 0],
      emissiveIntensity: 1,
      uvScale: [1, 1],
    });
  });

  it('M3d: emissiveIntensity: a number from 0 to 10, 1 without one, the entity over the material', () => {
    const of = (own?: number, file?: number) =>
      resolveMeshMaterial(
        own === undefined ? {} : { params: { emissiveIntensity: own } },
        file === undefined ? null : { emissiveIntensity: file },
      ).emissiveIntensity;
    expect([of(), of(undefined, 3), of(0, 3), of(10, 3)]).toEqual([1, 3, 0, 10]);
    const why = (v: unknown) => meshParamProblem('emissiveIntensity', v);
    expect([0, 0.5, 10].map(why)).toEqual([null, null, null]);
    for (const v of [-0.1, 10.1]) expect(why(v)).toBe('out of range [0, 10]');
    for (const v of ['1', true, NaN, [1]]) expect(why(v)).toBe('expected a number');
    expect(resolveMaterialValues({ emissiveIntensity: 4 })).toEqual({ emissiveIntensity: 4 });
    expect(checkMaterialValues({ emissiveIntensity: 11 })).toEqual([
      'values.emissiveIntensity: out of range [0, 10]',
    ]);
  });

  it('skips and reports each value that does not fit, keeps the others and the data', () => {
    const params = {
      roughness: 1.5,
      metallic: 1,
      emissive: [1, -1, 0],
      width: 2,
      color: [1, 1, 1],
    };
    const before = JSON.stringify(params);
    const dropped: DroppedMeshParam[] = [];
    expect(resolveMeshMaterial({ params }, null, dropped)).toEqual({
      ...BUILTIN_MESH_MATERIAL,
      metallic: 1,
    });
    expect(dropped.map((d) => d.id)).toEqual(['roughness', 'emissive', 'width', 'color']);
    expect(dropped[0]!.reason).toMatch(/\[0, 1\]/);
    expect(JSON.stringify(params)).toBe(before);
    dropped.length = 0;
    resolveMeshMaterial({ params: { roughness: true, emissive: 1 } }, null, dropped);
    expect(dropped.map((d) => d.id)).toEqual(['roughness', 'emissive']);
  });
});

describe('mesh data in the scene', () => {
  it('a new mesh stores no colour; the colour may be absent, not malformed', () => {
    expect(componentDefaultData(sceneRegistry, 'mesh', 'plane')).toEqual({ kind: 'plane' });
    expect(problem({})).toBeNull();
    expect(problem({ color: [1, 0, 0] })).toBeNull();
    expect(problem({ color: [1, 0] })).toMatch(/color/);
    expect(problem({ color: null })).toMatch(/color/);
  });

  it("params: the shape only (unknown names and ranges are the material's business)", () => {
    expect(problem({ params: {} })).toBeNull();
    expect(problem({ params: { roughness: 7, width: 0.1, on: true, tint: [1, 2] } })).toBeNull();
    for (const params of [
      [],
      1,
      null,
      { a: 'x' },
      { a: null },
      { a: NaN },
      { a: [1, 'x'] },
      { a: [] },
      { a: { b: 1 } },
      { 'a.b': 1 },
    ])
      expect(problem({ params } as JsonObject), JSON.stringify(params)).toMatch(/params/);
  });

  it('a shape change keeps the colour and the params; no colour stays none', () => {
    const params = { roughness: 0.1, emissive: [2, 0, 0] };
    expect(switchedKindData(sceneRegistry, mesh({ color: [1, 0, 0], params }), 'sphere')).toEqual({
      kind: 'sphere',
      color: [1, 0, 0],
      params,
    });
    expect(switchedKindData(sceneRegistry, mesh({}), 'plane')).toEqual({ kind: 'plane' });
  });

  it('removing the colour is an op with an inverse', () => {
    const scene: Scene = { version: 8, entities: [mesh({ color: [1, 0, 0] })] };
    const r = applySceneOp(scene, { op: 'set', id: 'm', path: rolePathOf('mesh', 'color') });
    expect(roleDataOf(r.scene.entities[0]!)).toEqual({ kind: 'cube' });
    expect(applySceneOp(r.scene, r.inverse[0]!).scene).toEqual(scene);
  });
});

describe('M4T: uvScale', () => {
  it('is a built-in value of 2 numbers, negative ones too; a mesh has its own over the material', () => {
    expect(resolveMeshMaterial({}).uvScale).toEqual([1, 1]);
    const material = { uvScale: [2, 2] as [number, number] };
    expect(resolveMeshMaterial({}, material).uvScale).toEqual([2, 2]);
    expect(resolveMeshMaterial({ params: { uvScale: [-3, 1] } }, material).uvScale).toEqual([
      -3, 1,
    ]);
    expect(meshParamProblem('uvScale', 2)).toMatch(/2 numbers/);
    const item = { type: 'mesh', data: {} };
    expect(drivenDataValue(item, ['params', 'uvScale'], [-4, 20])).toEqual([-4, 20]);
  });
});
