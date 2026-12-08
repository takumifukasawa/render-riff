import { describe, expect, it } from 'vitest';
import { srgbToLinear } from '@render-riff/gpu-pass';
import { sdfMapFiles, type Entity, type Scene } from '@render-riff/scene';
import { createSdfObjects, syncSdfObjects } from './sdf-objects';
import { roleSpec, rot, testEntity, withRole } from '@render-riff/scene/src/test-builders';

const sdf = (id: string, map: string, extra: Partial<Entity> = {}, enabled?: boolean): Entity =>
  withRole(
    testEntity({
      id,
      name: id,
      parent: null,
      transform: { t: [1, 2, 3], r: rot(), s: [2, 2, 2] },
      components: [],
      ...extra,
    }),
    roleSpec('sdf', undefined, {
      map,
      size: [0.5, 0.25, 0.5],
      color: [0.5, 1, 0],
      ...(enabled === undefined ? {} : { enabled }),
    }),
  );
const scene = (entities: Entity[]): Scene => ({ version: 5, entities });

describe('sdf objects from the scene (T416)', () => {
  it('every enabled sdf entity of both layers, world matrix, linear colour, distinct files', () => {
    const o = createSdfObjects();
    const src = {
      scene: scene([
        sdf('a', 'sphere.glsl'),
        sdf('b', 'blob.glsl'),
        sdf('off', 'x.glsl', {}, false),
      ]),
      runtime: scene([sdf('r', 'sphere.glsl')]),
      revision: 3,
    };
    expect(syncSdfObjects(o, src)).toBe(true);
    expect(o.list.map((x) => x.map)).toEqual(['sphere.glsl', 'blob.glsl', 'sphere.glsl']);
    expect(o.files).toEqual(['sphere.glsl', 'blob.glsl']);
    const a = o.list[0]!;
    expect(Array.from(a.model).slice(12, 15)).toEqual([1, 2, 3]);
    expect(a.model[0]).toBe(2);
    expect(a.halfSize).toEqual([0.5, 0.25, 0.5]);
    expect(a.color[0]).toBeCloseTo(srgbToLinear(0.5), 6);
    // the scene still references the disabled object's file (it is compiled when turned on)
    expect(sdfMapFiles([src.scene, src.runtime])).toEqual(['sphere.glsl', 'blob.glsl', 'x.glsl']);
  });

  it('rebuilds only on a revision change; no source = empty', () => {
    const o = createSdfObjects();
    const src = { scene: scene([sdf('a', 'sphere.glsl')]), runtime: scene([]), revision: 1 };
    syncSdfObjects(o, src);
    expect(syncSdfObjects(o, src)).toBe(false);
    expect(o.rebuilds).toBe(1);
    expect(syncSdfObjects(o, { ...src, revision: 2 })).toBe(true);
    expect(syncSdfObjects(o, null)).toBe(true);
    expect(o.list).toEqual([]);
    expect(syncSdfObjects(o, null)).toBe(false);
  });

  it('a child follows its parent', () => {
    const o = createSdfObjects();
    const parent: Entity = testEntity({
      id: 'p',
      name: 'p',
      parent: null,
      transform: { t: [10, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'empty',
      data: {},
      components: [],
    });
    syncSdfObjects(o, {
      scene: scene([parent, sdf('c', 'sphere.glsl', { parent: 'p' })]),
      runtime: scene([]),
      revision: 1,
    });
    expect(o.list[0]!.model[12]).toBe(11);
  });
});
