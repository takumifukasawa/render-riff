// M2b-1: `mesh.data.material`: what the scene accepts, which material files it needs, the cap.
import { describe, expect, it } from 'vitest';
import {
  applySceneOp,
  componentDataProblem,
  componentDefaultData,
  DEFAULT_MATERIAL_ID,
  MAX_MATERIAL_FILES,
  materialIdOf,
  sceneMaterialIds,
  sceneRegistry,
  switchedKindData,
  validateScene,
  type Entity,
  type JsonObject,
  type Scene,
} from './index';
import { rolePathOf, roleSpec, rot, testEntity, withRole } from './test-builders';

const mesh = (id: string, data: JsonObject = {}): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data,
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const problem = (material: unknown) =>
  componentDataProblem(sceneRegistry.components.get('mesh')!, { kind: 'cube', material });

describe('mesh.data.material', () => {
  it('is optional, a material id when present, and not stored on a new mesh', () => {
    expect(componentDefaultData(sceneRegistry, 'mesh', 'cube')).toEqual({ kind: 'cube' });
    for (const ok of [undefined, 'stripes', 'default', 'a-b_2']) expect(problem(ok)).toBeNull();
    for (const bad of [null, 1, '', 'a/b', '../a', 'a.b', 'a b', '__proto__', 'x'.repeat(65)])
      expect(problem(bad), String(bad)).toMatch(/^mesh\.material|^material/);
  });

  it('a shape change keeps it', () => {
    const e = mesh('m', { material: 'stripes', params: { width: 2 } });
    expect(switchedKindData(sceneRegistry, e, 'plane')).toEqual({
      kind: 'plane',
      material: 'stripes',
      params: { width: 2 },
    });
  });

  it('materialIdOf: its own, else the default material', () => {
    expect(materialIdOf('mesh', { material: 'stripes' })).toBe('stripes');
    expect(materialIdOf('mesh', {})).toBe(DEFAULT_MATERIAL_ID);
  });

  it('sceneMaterialIds: each needed file once; default only when a mesh names none', () => {
    const light = withRole(
      mesh('l'),
      roleSpec('light', 'point', { color: [1, 1, 1], intensity: 1, material: 'no' }),
    );
    expect(sceneMaterialIds([light])).toEqual([]);
    const a = mesh('a', { material: 'a' });
    const b = mesh('b', { material: 'b', enabled: false });
    expect(sceneMaterialIds([a, b, a, light])).toEqual(['a', 'b']);
    expect(sceneMaterialIds([a, mesh('c'), mesh('d')])).toEqual(['a', DEFAULT_MATERIAL_ID]);
  });
});

describe('MAX_MATERIAL_FILES', () => {
  const full = Array.from({ length: MAX_MATERIAL_FILES }, (_, i) =>
    mesh(`e${i}`, { material: `m${i}` }),
  );

  it('caps the distinct material files a layer names; default is not counted', () => {
    const extra = [mesh('x', { material: 'm0' }), mesh('y'), mesh('z', { material: 'default' })];
    expect(validateScene(scene(...full, ...extra)).ok).toBe(true);
    const r = validateScene(scene(...full, mesh('x', { material: 'one-more' })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(/entity x: too many material files \(limit 16/);
  });

  it('refuses an op that would name one more', () => {
    const s = scene(...full, mesh('x'));
    const set = (id: string, value?: unknown) =>
      applySceneOp(s, { op: 'set', id, path: rolePathOf('mesh', 'material'), value });
    expect(() => set('x', 'm1')).not.toThrow();
    expect(() => set('e1', 'one-more')).not.toThrow();
    expect(() => set('e1')).not.toThrow();
    expect(() => set('x', 'one-more')).toThrow(/too many material files/);
    expect(() => applySceneOp(s, { op: 'add', entities: [mesh('n')] })).not.toThrow();
    expect(() =>
      applySceneOp(s, { op: 'add', entities: [mesh('n', { material: 'one-more' })] }),
    ).toThrow(/too many material files/);
  });
});
