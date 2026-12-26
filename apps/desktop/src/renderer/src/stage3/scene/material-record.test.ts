// M4S: the one record writer of meshes and SDF objects (V4), and the kept look of both.
import { srgbToLinear } from '@render-riff/gpu-pass';
import { BUILTIN_MESH_MATERIAL, type MaterialDeclaration } from '@render-riff/scene';
import { expect, it } from 'vitest';
import { dropOldLooks, keptLook, type MaterialLooks } from './material-looks';
import { MESH_MATERIAL_FLOATS, packMaterialRecord } from './material-record';

const declaration: MaterialDeclaration = {
  doc: null,
  params: [
    {
      ...{ name: 'width', type: 'float', doc: '', unit: null, min: null, max: null },
      ...{ default: [7], offset: 0, size: 1 },
    },
  ],
};

it('writes every float: uvScale 1, no texture bits, the params of the given declaration', () => {
  const out = new Float32Array(MESH_MATERIAL_FLOATS * 2).fill(9);
  const v = { ...BUILTIN_MESH_MATERIAL, emissive: [1, 2, 3] as [number, number, number] };
  packMaterialRecord(out, MESH_MATERIAL_FLOATS, { ...v, emissiveIntensity: 2 }, undefined);
  const grey = Math.fround(srgbToLinear(0.8));
  expect([...out.slice(0, 28)]).toEqual(new Array(28).fill(9));
  expect([...out.slice(28)]).toEqual([
    ...[grey, grey, grey, 1, 2, 4, 6, 0, 0.5, 0, 1, 1],
    ...new Array<number>(16).fill(0),
  ]);
  packMaterialRecord(out, 0, v, declaration);
  expect(out[12]).toBe(7);
  packMaterialRecord(out, 0, { ...v, user: new Map([['width', 3]]) }, declaration);
  expect(out[12]).toBe(3);
});

it('an object keeps its look while the new material is on its way, also when it had none', () => {
  const looks: MaterialLooks<string> = new Map();
  const waits = new Set<string>();
  const materials = { waiting: (id: string) => waits.has(id) };
  const look = (build: number, material: string | undefined, data: string) =>
    keptLook(looks, build, 'e', material, data, materials);
  expect(look(0, undefined, 'plain')).toBeNull();
  waits.add('a');
  expect(look(1, 'a', 'new')).toMatchObject({ material: undefined, data: 'plain' });
  waits.clear();
  expect(look(2, 'a', 'new')).toBeNull();
  // its own material compiles again: its look follows the data
  waits.add('a');
  expect(look(3, 'a', 'newer')).toBeNull();
  dropOldLooks(looks, 3);
  expect(looks.size).toBe(1);
  dropOldLooks(looks, 4);
  expect(looks.size).toBe(0);
});
