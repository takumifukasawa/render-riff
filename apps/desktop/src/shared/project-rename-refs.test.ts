import { describe, expect, it } from 'vitest';
import {
  defaultScene,
  postProcessData,
  applySceneOps,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import {
  functionRenameProblem,
  isLutPath,
  renameRefChanges,
  renameRefOps,
  renamedPath,
  sdfMapOfPath,
} from './project-rename-refs';
import {
  roleDataOf,
  roleSpec,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

/** PB06 (Q124 rewrite): the pure part, shared by main (saved scenes) and the editor (open scene). */
const base: Entity = testEntity({
  id: 'x',
  name: 'x',
  parent: null,
  transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'sdf',
  data: {},
  components: [],
});
const sdf = (id: string, name: string, map: string): Entity =>
  withRole(
    { ...base, id, name },
    roleSpec('sdf', undefined, { map, size: [1, 1, 1], color: [1, 1, 1] }),
  );
const post = (id: string, name: string, lut: string): Entity =>
  withRole(
    { ...base, id, name },
    roleSpec('postProcess', undefined, postProcessData({ 'grade.lut.path': lut })),
  );
const sceneOf = (...entities: Entity[]): Scene => ({ ...defaultScene(), entities });

describe('renamedPath', () => {
  it('maps the item and what is inside it, nothing else', () => {
    const item = { from: 'sdf/a.glsl', to: 'sdf/b.glsl' };
    expect(renamedPath('sdf/a.glsl', item)).toBe('sdf/b.glsl');
    expect(renamedPath('sdf/a.glsl.bak', item)).toBeNull();
    const dir = { from: 'luts', to: 'colors' };
    expect(renamedPath('luts/warm.cube', dir)).toBe('colors/warm.cube');
    expect(renamedPath('luts2/warm.cube', dir)).toBeNull();
  });
});

describe('renameRefChanges', () => {
  const scene = sceneOf(
    sdf('a', 'Ball', 'sphere.glsl'),
    sdf('b', 'Blob', 'blob.glsl'),
    post('p', 'Grade', 'luts/warm.cube'),
  );

  it('an SDF map file follows the rename', () => {
    const r = renameRefChanges(scene, { from: 'sdf/sphere.glsl', to: 'sdf/ball.glsl' });
    expect(r.problem).toBeNull();
    expect(r.changes).toMatchObject([
      {
        id: 'a',
        kind: 'SDF object',
        from: 'sdf/sphere.glsl',
        to: 'sdf/ball.glsl',
        newValue: 'ball.glsl',
      },
    ]);
  });

  it('a LUT file and a LUT folder follow the rename', () => {
    expect(
      renameRefChanges(scene, { from: 'luts/warm.cube', to: 'luts/cool.cube' }).changes,
    ).toMatchObject([{ id: 'p', kind: 'Post Process Volume', newValue: 'luts/cool.cube' }]);
    expect(renameRefChanges(scene, { from: 'luts', to: 'colors' }).changes).toMatchObject([
      { id: 'p', newValue: 'colors/warm.cube' },
    ]);
  });

  it('other items change nothing', () => {
    expect(renameRefChanges(scene, { from: 'sdf/other.glsl', to: 'sdf/x.glsl' })).toEqual({
      changes: [],
      problem: null,
    });
  });

  it('a new name the reference could not load is a problem, naming the user', () => {
    expect(
      renameRefChanges(scene, { from: 'sdf/sphere.glsl', to: 'sdf/ball one.glsl' }).problem,
    ).toMatch(/SDF object "Ball".*sdf\/ball one\.glsl/);
    // the sdf folder itself: the maps must stay in sdf/
    expect(renameRefChanges(scene, { from: 'sdf', to: 'maps' }).problem).toMatch(/must be sdf\//);
    expect(
      renameRefChanges(scene, { from: 'luts/warm.cube', to: 'luts/warm.txt' }).problem,
    ).toMatch(/Post Process Volume "Grade".*LUT/);
  });

  it('the ops rewrite exactly those values (the same ops main and the editor apply)', () => {
    const { changes } = renameRefChanges(scene, { from: 'sdf/sphere.glsl', to: 'sdf/ball.glsl' });
    const next = applySceneOps(scene, renameRefOps(changes)).scene;
    expect((roleDataOf(next.entities[0]!) as { map: string }).map).toBe('ball.glsl');
    expect((roleDataOf(next.entities[1]!) as { map: string }).map).toBe('blob.glsl');
    const lut = renameRefChanges(scene, { from: 'luts', to: 'colors' }).changes;
    const next2 = applySceneOps(scene, renameRefOps(lut)).scene;
    expect(JSON.stringify(roleDataOf(next2.entities[2]!))).toContain('colors/warm.cube');
  });
});

describe('path shapes', () => {
  it('sdfMapOfPath / isLutPath', () => {
    expect(sdfMapOfPath('sdf/a.glsl')).toBe('a.glsl');
    expect(sdfMapOfPath('sdf/sub/a.glsl')).toBeNull();
    expect(sdfMapOfPath('maps/a.glsl')).toBeNull();
    expect(isLutPath('luts/a.cube')).toBe(true);
    expect(isLutPath('luts/a.glsl')).toBe(false);
    expect(isLutPath('a.cube')).toBe(false);
  });
});

describe('functionRenameProblem', () => {
  const fns = [
    { id: 'vfx.pc.update', label: 'Point cloud · update', sketch: 'vfx-pc', file: 'update.glsl' },
    { id: 'sdf.sphere', label: 'SDF · sphere', sketch: 'sdf', file: 'sphere.glsl' },
  ];
  it('a function file may be renamed to a loadable name, also through its folder', () => {
    expect(
      functionRenameProblem({ from: 'vfx-pc/update.glsl', to: 'vfx-pc/step.glsl' }, fns),
    ).toBeNull();
    expect(functionRenameProblem({ from: 'vfx-pc', to: 'vfx-pc2' }, fns)).toBeNull();
    expect(functionRenameProblem({ from: 'other', to: 'x' }, fns)).toBeNull();
  });
  it('a name the sketch files cannot load is refused, naming the function', () => {
    expect(
      functionRenameProblem({ from: 'vfx-pc/update.glsl', to: 'vfx-pc/my step.glsl' }, fns),
    ).toMatch(/Point cloud · update.*vfx-pc\/my step\.glsl/);
    expect(functionRenameProblem({ from: 'vfx-pc', to: 'vfx pc' }, fns)).toMatch(/Point cloud/);
    expect(functionRenameProblem({ from: 'sdf', to: 'maps' }, fns)).toMatch(/SDF · sphere/);
  });
});
