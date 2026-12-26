// M2d: the material files a scene uses, and what a Rename changes in it.
import { describe, expect, it } from 'vitest';
import { applySceneOps, defaultScene, materialRefOf, type Scene } from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import { DEFAULT_MATERIAL_PATH, materialOfPath, meshMaterialRefs } from './project-material-refs';
import { refChangeNames, renameRefChanges, renameRefOps } from './project-rename-refs';

const mesh = (id: string, data: Record<string, unknown> = {}) =>
  testEntity({ id, name: id.toUpperCase(), role: 'mesh', sub: 'cube', data });
const scene: Scene = {
  ...defaultScene(),
  entities: [
    mesh('a', { material: 'gold', params: { roughness: 0.1 } }),
    mesh('b', { material: 'goldish' }),
    mesh('c'),
    mesh('d'),
    mesh('e', { material: 'default' }),
  ],
};
const file = (id: string) => `materials/${id}.material.json`;

describe('the materials of a scene (M2d)', () => {
  it('names the meshes; those without a material are one implicit use of `default`', () => {
    expect(meshMaterialRefs(scene)).toEqual([
      { path: file('gold'), by: 'mesh "A"' },
      { path: file('goldish'), by: 'mesh "B"' },
      { path: file('default'), by: 'mesh "E"' },
      {
        path: DEFAULT_MATERIAL_PATH,
        by: 'every mesh without a material of its own (2)',
        implicit: true,
      },
    ]);
    expect(materialOfPath(file('gold'))).toBe('gold');
    expect(materialOfPath('materials/gold.glsl')).toBeNull();
    expect(materialOfPath('materials/sub/gold.material.json')).toBeNull();
  });

  it('a rename moves the meshes that name it and nothing else of them', () => {
    const { changes, problem } = renameRefChanges(scene, { from: file('gold'), to: file('brass') });
    expect(problem).toBeNull();
    expect(refChangeNames(changes)).toEqual(['Mesh "A"']);
    const next = applySceneOps(scene, renameRefOps(changes)).scene;
    expect(next.entities.map(materialRefOf)).toEqual([
      'brass',
      'goldish',
      undefined,
      undefined,
      'default',
    ]);
    expect(JSON.stringify(next.entities[0])).toContain('{"roughness":0.1}');
    // the shader's name is in the material file, not in the scene
    expect(
      renameRefChanges(scene, { from: 'materials/gold.glsl', to: 'materials/x.glsl' }).changes,
    ).toEqual([]);
  });

  it('from `default`: the meshes that name it follow, the others name nothing to follow', () => {
    const { changes } = renameRefChanges(scene, { from: file('default'), to: file('base') });
    expect(changes.map((c) => c.id)).toEqual(['e']);
  });

  it('M4S: an SDF object counts when it names one; without, it is no use of `default`', () => {
    const sdf = (id: string, data: Record<string, unknown> = {}) =>
      testEntity({ id, name: id, role: 'sdf', data: { map: 'm.glsl', size: [1, 1, 1], ...data } });
    const s: Scene = { ...scene, entities: [sdf('s', { material: 'gold' }), sdf('plain')] };
    expect(meshMaterialRefs(s)).toEqual([{ path: file('gold'), by: 'SDF object "s"' }]);
    const { changes } = renameRefChanges(s, { from: file('gold'), to: file('brass') });
    expect(refChangeNames(changes)).toEqual(['SDF object "s"']);
    const next = applySceneOps(s, renameRefOps(changes)).scene;
    expect(next.entities.map(materialRefOf)).toEqual(['brass', undefined]);
    expect(renameRefChanges(s, { from: file('gold'), to: 'materials/x.json' }).problem).toMatch(
      /^SDF object "s" uses/,
    );
  });

  it('a name that is no material, and the folder, are refused with the mesh that uses it', () => {
    for (const item of [
      { from: file('gold'), to: file('old gold') },
      { from: file('gold'), to: 'materials/gold.json' },
      { from: 'materials', to: 'looks' },
    ])
      expect(renameRefChanges(scene, item).problem).toMatch(/^Mesh "A" uses materials\/gold/);
  });
});
