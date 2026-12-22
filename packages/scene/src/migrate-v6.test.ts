/**
 * V604 (decision 0024 C): the v5 -> v6 migration (the actor becomes the primary component) and the
 * round trip of every older version to the same v6 scene.
 */
import { describe, expect, it } from 'vitest';
import { asV5Entity, beforeVfxLanes, DEFAULT_SCENE_V1, legacyDefaultScene } from './fixtures-v1';
import {
  createCoreRegistry,
  migrateScene,
  migrateSceneV5,
  parseSceneFile,
  readScene,
  registerComponentType,
  serializeSceneFile,
  type Entity,
  type SceneRegistry,
} from './index';

const v5 = (...entities: unknown[]) => ({ version: 5, entities });
const v5Entity = (id: string, actor: unknown, components: unknown[] = []) => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor,
  components,
});
const migrated = (raw: unknown, r?: SceneRegistry): Entity[] => {
  const m = migrateScene(raw, {}, r);
  if (!m.ok) throw new Error(m.problem);
  return (m.scene as { entities: Entity[] }).entities;
};

describe('migration v5 -> v6 (V604)', () => {
  it('the actor becomes the FIRST component, id c-<type>, sub as data.kind', () => {
    const orbit = {
      id: 'c-orbit',
      type: 'orbit',
      data: { target: null, distance: 1, yaw: 0, pitch: 0, lag: 0 },
    };
    const raw = v5(
      v5Entity('l', { type: 'light', sub: 'point', data: { color: [1, 1, 1], intensity: 2 } }, [
        orbit,
      ]),
    );
    const before = JSON.stringify(raw);
    const [l] = migrated(raw);
    expect(JSON.stringify(raw)).toBe(before); // pure
    expect(l).toEqual({
      ...v5Entity('l', undefined),
      transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] }, // and v6 -> v7: degrees
      actor: undefined,
      components: [
        { id: 'c-light', type: 'light', data: { color: [1, 1, 1], intensity: 2, kind: 'point' } },
        orbit,
      ],
    } as unknown as Entity);
    expect('actor' in l!).toBe(false);
  });

  it('a taken c-<type> id gets the next free one (deterministic)', () => {
    const taken = [
      { id: 'c-light', type: 'blob', data: {} },
      { id: 'c-light-2', type: 'blob', data: {} },
    ];
    const raw = v5(v5Entity('l', { type: 'light', sub: 'spot', data: {} }, taken));
    expect(migrated(raw)[0]!.components.map((c) => c.id)).toEqual([
      'c-light-3',
      'c-light',
      'c-light-2',
    ]);
    expect(migrated(raw)).toEqual(migrated(raw));
  });

  it('kind: overwrites a data.kind only for a type registered with kinds', () => {
    const raw = v5(v5Entity('l', { type: 'light', sub: 'spot', data: { kind: 'old' } }));
    expect(migrated(raw)[0]!.components[0]!.data['kind']).toBe('spot');
    // a registered type without kinds that (wrongly) had a sub: data.kind kept when present
    const cam = v5(v5Entity('c', { type: 'camera', sub: 'x', data: { kind: 'mine' } }));
    expect(migrated(cam)[0]!.components[0]!.data['kind']).toBe('mine');
  });

  it('a Missing type keeps its data as-is; its sub goes into kind only when kind is free', () => {
    const free = v5(v5Entity('h', { type: 'hologram', sub: 'v3', data: { beams: 2 } }));
    expect(migrated(free)[0]!.components).toEqual([
      { id: 'c-hologram', type: 'hologram', data: { beams: 2, kind: 'v3' } },
    ]);
    const taken = v5(
      v5Entity('h', { type: 'hologram', sub: 'v3', data: { kind: 'own', beams: 2 } }),
    );
    expect(migrated(taken)[0]!.components[0]!.data).toEqual({ kind: 'own', beams: 2 });
    // no sub: nothing is added
    const plain = v5(v5Entity('h', { type: 'hologram', data: { beams: 2 } }));
    expect(migrated(plain)[0]!.components[0]!.data).toEqual({ beams: 2 });
  });

  it('empty becomes no component (its data is dropped)', () => {
    const raw = v5(
      v5Entity('g', { type: 'empty', data: { stray: 1 } }, [{ id: 'c-x', type: 'blob', data: {} }]),
    );
    expect(migrated(raw)[0]!.components).toEqual([{ id: 'c-x', type: 'blob', data: {} }]);
  });

  it('the kind rule follows the registry the file is read with (an extension type with kinds)', () => {
    const r = createCoreRegistry();
    registerComponentType(r, {
      id: 'hologram',
      label: 'Hologram',
      owner: 'ext',
      addable: true,
      primary: true,
      kinds: [{ id: 'v3', label: 'V3' }],
      defaultData: () => ({}),
    });
    const raw = v5(v5Entity('h', { type: 'hologram', sub: 'v3', data: { kind: 'own' } }));
    expect(migrated(raw, r)[0]!.components[0]!.data['kind']).toBe('v3');
    expect(readScene(raw, r).ok).toBe(true);
  });

  it('migrateSceneV5 leaves entities it cannot read alone (validation reports them)', () => {
    const out = migrateSceneV5({
      version: 5,
      entities: [3, { id: 'x', actor: 'nope', components: [] }],
    });
    expect(out['entities']).toEqual([3, { id: 'x', actor: 'nope', components: [] }]);
  });
});

describe('two registered primaries on one entity (V604)', () => {
  it('a file whose entity gets a second primary (an extension loaded later) is refused, naming both', () => {
    const r = createCoreRegistry();
    registerComponentType(r, {
      id: 'hologram',
      label: 'Hologram',
      owner: 'ext',
      addable: true,
      primary: true,
      defaultData: () => ({}),
    });
    const text = serializeSceneFile({
      version: 8,
      entities: [
        {
          ...(v5Entity('lamp', undefined) as unknown as Entity),
          transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] } as Entity['transform'],
          components: [
            {
              id: 'c-light',
              type: 'light',
              data: { kind: 'point', color: [1, 1, 1], intensity: 1 },
            },
            { id: 'c-hologram', type: 'hologram', data: {} },
          ],
        },
      ].map((e: Entity & { actor?: unknown }) => {
        const out = { ...e };
        delete out.actor;
        return out;
      }),
    });
    // without the extension the hologram is a Missing component: the file reads
    expect(parseSceneFile(text).ok).toBe(true);
    const r2 = readScene(JSON.parse(text)['scene'], r);
    expect(r2.ok).toBe(false);
    if (!r2.ok)
      expect(r2.problem).toBe(
        'entity lamp: two primary components c-light (light) and c-hologram (hologram); an entity has at most one (remove one)',
      );
  });
});

describe('round trip: v1..v5 to the same current scene (V604; V605: v7)', () => {
  it('the legacy default scene written in each older version reads to the same v6 scene', () => {
    const want = legacyDefaultScene();
    const asV5 = beforeVfxLanes(want.entities).map(asV5Entity);
    // v5: the actor form with component lists; v4: component maps (the defaults hold lists that
    // v4 -> v5 leaves alone, as the earlier steps' appended entities are)
    const v4Entities: Record<string, unknown>[] = asV5.map((e) => ({
      ...e,
      components: Object.fromEntries(
        (e['components'] as { type: string; data: unknown }[]).map((c) => [c.type, c.data]),
      ),
    }));
    for (const [version, scene] of [
      [1, DEFAULT_SCENE_V1],
      [2, { version: 2, entities: v4Entities.slice(0, 4) }],
      [3, { version: 3, entities: v4Entities.filter((e) => e['id'] !== 'post-process') }],
      [4, { version: 4, entities: v4Entities }],
      [5, { version: 5, entities: asV5 }],
    ] as const) {
      const r = readScene(scene);
      expect(r, `v${version}`).toEqual({ ok: true, scene: want, migratedFrom: version });
    }
    // and a saved v6 file reads back unchanged
    expect(parseSceneFile(serializeSceneFile(want))).toEqual({ ok: true, scene: want });
  });
});
