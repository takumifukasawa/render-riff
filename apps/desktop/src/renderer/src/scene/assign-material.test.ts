// M4S (plan V6): the first material of an SDF object takes a colour that is still the default off,
// through the screen's edit and through scene.apply, in the same undo step.
import { describe, expect, it } from 'vitest';
import { DEFAULT_SDF_COLOR, defaultScene, type Entity } from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import { sceneApply } from '../api/editor/scene';
import { assignMaterial } from './assign-material';
import { createEditorScene, undoEditorScene } from './scene-store';

const sdf = (id: string, color: readonly number[]): Entity =>
  testEntity({
    ...{ id, name: id, role: 'sdf' },
    data: { map: 'm.glsl', size: [1, 1, 1], color: [...color] },
  });
const entities = [
  sdf('old', DEFAULT_SDF_COLOR),
  sdf('own', [1, 0, 0]),
  testEntity({ id: 'mesh', name: 'mesh', role: 'mesh', sub: 'cube' }),
  testEntity({ id: 'none', name: 'none', role: 'empty' }),
];
const make = () => createEditorScene('main', { ...defaultScene(), entities });
const looks = (store: ReturnType<typeof make>) =>
  store.doc.scene.entities.map(({ components: [c] }) => [c?.data['material'], c?.data['color']]);

describe('the first material of an SDF object (M4S)', () => {
  it('assignMaterial: SDF objects and meshes, one undo step', () => {
    const store = make();
    expect(assignMaterial(store, ['old', 'own', 'mesh', 'none'], 'gold')).toBe(true);
    expect(looks(store)).toEqual([
      ['gold', undefined],
      ['gold', [1, 0, 0]],
      ['gold', undefined],
      [undefined, undefined],
    ]);
    expect(undoEditorScene(store)).toBe(true);
    expect(store.doc.scene.entities).toEqual(entities);
  });

  it('scene.apply: the same', () => {
    const store = make();
    const path = ['components', entities[0]!.components[0]!.id, 'data', 'material'];
    const rt = { store, sync: { seq: 0 } } as unknown as Parameters<typeof sceneApply>[0];
    sceneApply(rt, { ops: [{ op: 'set', id: 'old', path, value: 'gold' }] });
    expect(looks(store)[0]).toEqual(['gold', undefined]);
    expect(undoEditorScene(store)).toBe(true);
    expect(store.doc.scene.entities).toEqual(entities);
  });
});
