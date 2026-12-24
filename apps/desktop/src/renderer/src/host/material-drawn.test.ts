import type { Entity } from '@render-riff/scene';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import { expect, it } from 'vitest';
import { createDrawnMaterials, scanDrawnMaterials } from './material-drawn';

const entity = (id: string, role: string, data: Record<string, unknown>): Entity =>
  testEntity({
    id,
    name: id,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role,
    ...(role === 'mesh' ? { sub: 'cube' } : {}),
    data,
  } as never);
const mesh = (id: string, material?: string) => entity(id, 'mesh', material ? { material } : {});

it('F4R: the ids of both layers, changed only when the set of them does', () => {
  const d = createDrawnMaterials();
  let revision = 0;
  const scan = (scene: Entity[], runtime: Entity[] = []) =>
    scanDrawnMaterials(d, {
      scene: { version: 8, entities: scene } as never,
      runtime: { version: 8, entities: runtime } as never,
      revision: ++revision,
    });
  const ids = () => [...d.ids.keys()];
  expect(scan([])).toBe(false);
  expect(scan([mesh('1', 'a'), mesh('2')], [mesh('3', 'b')])).toBe(true);
  expect(ids()).toEqual(['a', 'default', 'b']);
  // another order, another entity: the same materials
  expect(scan([mesh('3', 'b'), mesh('2'), mesh('4', 'a')])).toBe(false);
  // one goes and one comes: as many as before
  expect(scan([mesh('1', 'c'), mesh('2'), mesh('3', 'b')])).toBe(true);
  // the ones that were there stay first (the cap counts in this order)
  expect(ids()).toEqual(['default', 'b', 'c']);
  expect(scan([])).toBe(true);
  expect(ids()).toEqual([]);
});
