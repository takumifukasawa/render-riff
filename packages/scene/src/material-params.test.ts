// M2b-1: a material's declared params: which value wins, what is skipped, where the floats go.
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_MESH_MATERIAL,
  checkMaterialValues,
  MATERIAL_USER_FLOATS,
  meshParamProblem,
  packMaterialParams,
  resolveMaterialValues,
  resolveMeshMaterial,
  type DroppedMeshParam,
  type MaterialDeclaration,
  type MaterialParam,
} from './index';

// the declaration the compiler returns for the "M2a" test of
// packages/shader-compiler-wasm/src/index.test.ts
const STRIPES: MaterialDeclaration = {
  doc: 'Stripes 縞.',
  params: [
    {
      name: 'width',
      type: 'float',
      default: [0.1],
      min: 0.001,
      max: null,
      unit: 'm',
      doc: 'Width.',
      offset: 0,
      size: 1,
    },
    {
      name: 'tint',
      type: 'vec3',
      default: [1, 0.5, 0],
      min: null,
      max: null,
      unit: null,
      doc: 'Tint.',
      offset: 1,
      size: 3,
    },
    {
      name: 'flip',
      type: 'bool',
      default: [1],
      min: null,
      max: null,
      unit: null,
      doc: 'Flip.',
      offset: 4,
      size: 1,
    },
  ],
};
const COUNT: MaterialParam = {
  name: 'count',
  type: 'int',
  default: [3],
  min: 1,
  max: 8,
  unit: null,
  doc: 'Count.',
  offset: 5,
  size: 1,
};
const MIXED: MaterialDeclaration = { doc: null, params: [...STRIPES.params, COUNT] };

describe('meshParamProblem with a declaration', () => {
  it.each<[string, unknown, RegExp | null]>([
    ['width', 0.001, null],
    ['width', 0, /out of range \[0\.001, inf\]/],
    ['width', true, /expected a number/],
    ['width', NaN, /expected a number/],
    ['tint', [-1, 2, 3], null],
    ['tint', [1, 2], /expected 3 numbers/],
    ['tint', 1, /expected 3 numbers/],
    ['flip', false, null],
    ['flip', 1, /expected a boolean/],
    ['count', 8, null],
    ['count', 9, /out of range \[1, 8\]/],
    ['count', 1.5, /expected an integer/],
    ['nope', 1, /no such param/],
    ['toString', 1, /no such param/],
    ['roughness', 2, /out of range/],
  ])('%s = %j', (name, value, reason) => {
    const p = meshParamProblem(name, value, MIXED);
    if (reason === null) expect(p).toBeNull();
    else expect(p).toMatch(reason);
  });

  it('min / max hold for each component of a vector', () => {
    const v: MaterialParam = { ...STRIPES.params[1]!, min: 0, max: 1 };
    const d = { doc: null, params: [v] };
    expect(meshParamProblem('tint', [0, 1, 0.5], d)).toBeNull();
    expect(meshParamProblem('tint', [0, 1.1, 0.5], d)).toMatch(/out of range \[0, 1\]/);
  });

  it('null = not known yet: only the built-in values are checked', () => {
    expect(meshParamProblem('width', -1, null)).toBeNull();
    expect(meshParamProblem('metallic', -1, null)).toMatch(/out of range/);
  });
});

describe('value resolution', () => {
  it('declaration default < file < entity, value by value', () => {
    const file = resolveMaterialValues({ color: [1, 0, 0], roughness: 0.2, width: 0.5 }, MIXED);
    expect(file.color).toEqual([1, 0, 0]);
    expect(Object.fromEntries(file.user!)).toEqual({
      width: 0.5,
      tint: [1, 0.5, 0],
      flip: true,
      count: 3,
    });
    const data = {
      color: [0, 1, 0] as [number, number, number],
      params: { width: 2, metallic: 1 },
    };
    const v = resolveMeshMaterial(data, file, undefined, MIXED);
    expect(v).toMatchObject({ color: [0, 1, 0], roughness: 0.2, metallic: 1, emissive: [0, 0, 0] });
    expect(Object.fromEntries(v.user!)).toEqual({
      width: 2,
      tint: [1, 0.5, 0],
      flip: true,
      count: 3,
    });
    // the material's own values are shared by every entity: never written
    expect(file.user!.get('width')).toBe(0.5);
    expect(resolveMeshMaterial({}, file, undefined, MIXED).user).toBe(file.user);
  });

  it('a declaration without file values gives the declared defaults', () => {
    expect(resolveMeshMaterial({}, null, undefined, STRIPES).user!.get('width')).toBe(0.1);
    expect(resolveMeshMaterial({}, null)).toEqual(BUILTIN_MESH_MATERIAL);
  });

  it('drops the bad values one by one with a reason', () => {
    const dropped: DroppedMeshParam[] = [];
    const values = { color: [1, 0], roughness: 3, metallic: 1, width: 'x', count: 2, nope: 1 };
    const file = resolveMaterialValues(values, MIXED, dropped);
    expect(dropped.map((d) => d.id)).toEqual(['color', 'roughness', 'width', 'nope']);
    expect(file).not.toHaveProperty('color');
    expect(file).not.toHaveProperty('roughness');
    expect(file.metallic).toBe(1);
    expect(file.user!.get('width')).toBe(0.1);
    expect(file.user!.get('count')).toBe(2);
    dropped.length = 0;
    const params = { flip: 1, count: 4, nope: 1 };
    const v = resolveMeshMaterial({ params }, file, dropped, MIXED);
    expect(dropped.map((d) => d.id)).toEqual(['flip', 'nope']);
    expect(v.user!.get('count')).toBe(4);
    expect(v.user!.get('flip')).toBe(true);
  });

  it('a declaration not known yet: user values wait, without a complaint', () => {
    const dropped: DroppedMeshParam[] = [];
    const file = resolveMaterialValues({ metallic: 1, width: 1 }, null, dropped);
    expect(file).toEqual({ metallic: 1 });
    const v = resolveMeshMaterial({ params: { width: 1 } }, file, dropped, null);
    expect(v).toEqual({ ...BUILTIN_MESH_MATERIAL, metallic: 1 });
    expect(dropped).toEqual([]);
  });

  it('checkMaterialValues names each problem', () => {
    expect(checkMaterialValues({ width: 1, color: [1, 1, 1] }, STRIPES)).toEqual([]);
    expect(checkMaterialValues({ width: 0, nope: 1, color: 1 }, STRIPES)).toEqual([
      'values.width: out of range [0.001, inf]',
      'values.nope: the material has no such param',
      'values.color: expected 3 numbers (sRGB r, g, b)',
    ]);
    expect(checkMaterialValues({ nope: 1 }, null)).toEqual([]);
  });
});

describe('packMaterialParams', () => {
  it('writes float / vec3 / bool / int at their offsets and clears the rest', () => {
    const out = new Float32Array(2 + MATERIAL_USER_FLOATS + 1).fill(7);
    const { user } = resolveMaterialValues({ width: 0.5, tint: [2, 3, 4], flip: false }, MIXED);
    packMaterialParams(MIXED, user, out, 2);
    expect([...out]).toEqual([7, 7, 0.5, 2, 3, 4, 0, 3, ...Array<number>(10).fill(0), 7]);
    packMaterialParams(MIXED, new Map([['flip', true]]), out, 2);
    expect([...out.subarray(3, 8)]).toEqual([1, 0.5, 0, 1, 3]);
    expect(out[2]).toBeCloseTo(0.1);
    // a material without params
    packMaterialParams(null, undefined, out, 2);
    expect([...out.subarray(2, 18)]).toEqual(Array<number>(16).fill(0));
  });
});
