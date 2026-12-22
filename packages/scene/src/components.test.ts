/**
 * SA01 (decision 0022 A): components are a flat list per entity `[{id, type, data}]` with stable
 * ids (several of one type allowed); op paths address list items by id; scene version 5 with the
 * v4 -> v5 migration.
 */
import { describe, expect, it } from 'vitest';
import {
  applySceneDoc,
  applySceneOp,
  applySceneOps,
  beginSceneTx,
  commitSceneTx,
  componentIdFor,
  componentsOfType,
  createSceneDoc,
  findComponent,
  migrateScene,
  migrateSceneV4,
  newComponentId,
  readScene,
  SCENE_VERSION,
  undoSceneDoc,
  validateScene,
  type ComponentItem,
  type Entity,
  type Scene,
  type SceneOp,
} from './index';
import { rot, testEntity } from './test-builders';

const orbit = (id: string, distance = 4): ComponentItem => ({
  id,
  type: 'orbit',
  data: { target: null, distance, yaw: 0, pitch: 0, lag: 0 },
});
const follow = (id: string): ComponentItem => ({
  id,
  type: 'follow',
  data: { target: null, positionLag: 0, rotationLag: 0 },
});
const ent = (id: string, components: ComponentItem[] = []): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components,
  });
const scene = (...entities: Entity[]): Scene => ({ version: SCENE_VERSION, entities });
const roundTrip = (s: Scene, op: SceneOp): Scene => {
  const before = JSON.stringify(s);
  const r = applySceneOp(s, op);
  expect(JSON.stringify(s)).toBe(before);
  expect(applySceneOps(r.scene, r.inverse).scene).toEqual(s);
  return r.scene;
};

describe('component list (scene version 5; V604: version 6; V605: version 7)', () => {
  it('is version 8 (V605: rotation in degrees; G1d: VFX lanes as entities)', () => {
    expect(SCENE_VERSION).toBe(8);
  });
  it('accepts several components of one type', () => {
    const s = scene(ent('a', [orbit('c-1'), orbit('c-2', 6), follow('c-3')]));
    expect(validateScene(s).ok).toBe(true);
  });
  it('refuses duplicate component ids within an entity', () => {
    const r = validateScene(scene(ent('a', [orbit('c-1'), follow('c-1')])));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.problem).toMatch(/duplicate component id c-1/);
  });
  it('allows the same component id on two entities', () => {
    expect(validateScene(scene(ent('a', [orbit('c-1')]), ent('b', [orbit('c-1')]))).ok).toBe(true);
  });
  it.each<[string, unknown, RegExp]>([
    ['a map', {}, /components must be an array/],
    ['an item without id', [{ type: 'orbit', data: {} }], /component id/],
    ['an item with an extra key', [{ ...orbit('c-1'), x: 1 }], /unknown component key x/],
    ['an item whose data is not an object', [{ id: 'c', type: 'blob', data: 3 }], /data/],
    ['a primary type with bad data', [{ id: 'c', type: 'mesh', data: {} }], /mesh\.kind/],
    [
      'bad registered data',
      [{ id: 'c', type: 'orbit', data: { target: null } }],
      /orbit\.distance/,
    ],
  ])('refuses %s', (_, components, re) => {
    const r = validateScene(scene({ ...ent('a'), components } as unknown as Entity));
    expect(!r.ok && r.problem).toMatch(re);
  });
});

describe('component helpers', () => {
  const e = ent('a', [follow('c-0'), orbit('c-1'), orbit('c-2', 6)]);
  it('findComponent returns the first of a type', () => {
    expect(findComponent(e, 'orbit')?.id).toBe('c-1');
    expect(findComponent(e, 'orbit')?.data.distance).toBe(4);
    expect(findComponent(e, 'nothing')).toBeUndefined();
  });
  it('componentsOfType returns every one of a type, in list order', () => {
    expect(componentsOfType(e, 'orbit').map((c) => c.id)).toEqual(['c-1', 'c-2']);
    expect(componentsOfType(e, 'nothing')).toEqual([]);
  });
  it('newComponentId makes a fresh c- id that is not taken', () => {
    const seq = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.5];
    let i = 0;
    const random = () => seq[Math.min(i++, seq.length - 1)]!;
    const id = newComponentId((x) => x === 'c-0000000000', random);
    expect(id).toMatch(/^c-[0-9a-z]{10}$/);
    expect(id).not.toBe('c-0000000000');
  });
  it('componentIdFor is deterministic and unique among the taken ids', () => {
    expect(componentIdFor('orbit', () => false)).toBe('c-orbit');
    const taken = new Set(['c-orbit', 'c-orbit-2']);
    expect(componentIdFor('orbit', (x) => taken.has(x))).toBe('c-orbit-3');
  });
});

describe('op paths address list items by id', () => {
  const base = scene(ent('a', [orbit('c-abc'), follow('c-f')]));
  it('sets a field through an item id and inverts it', () => {
    const s = roundTrip(base, {
      op: 'set',
      id: 'a',
      path: ['components', 'c-abc', 'data', 'distance'],
      value: 9,
    });
    expect(findComponent(s.entities[0]!, 'orbit')?.data.distance).toBe(9);
  });
  it('a numeric index still works', () => {
    const s = roundTrip(base, {
      op: 'set',
      id: 'a',
      path: ['components', 0, 'data', 'distance'],
      value: 7,
    });
    expect(s.entities[0]!.components[0]!.data['distance']).toBe(7);
  });
  it('an id path survives reordering of the list', () => {
    const reordered = scene(ent('a', [follow('c-f'), orbit('c-abc')]));
    const op: SceneOp = {
      op: 'set',
      id: 'a',
      path: ['components', 'c-abc', 'data', 'distance'],
      value: 5,
    };
    const s = applySceneOp(reordered, op).scene;
    expect(s.entities[0]!.components.map((c) => c.id)).toEqual(['c-f', 'c-abc']);
    expect(s.entities[0]!.components[1]!.data['distance']).toBe(5);
    // the inverse is id-addressed too: undo after another reorder still hits the right item
    const inv = applySceneOp(base, op).inverse;
    expect(inv[0]).toMatchObject({ path: ['components', 'c-abc', 'data', 'distance'] });
  });
  it('an unknown item id inside the path fails', () => {
    expect(() =>
      applySceneOp(base, {
        op: 'set',
        id: 'a',
        path: ['components', 'c-nope', 'data', 'distance'],
        value: 1,
      }),
    ).toThrow(expect.objectContaining({ name: 'SceneOpError' }));
  });
});

describe('add / remove a component item with ops', () => {
  const base = scene(ent('a', [orbit('c-abc'), follow('c-f')]));
  it('adds an item: set [components, <new id>] appends it; the inverse removes it', () => {
    const s = roundTrip(base, {
      op: 'set',
      id: 'a',
      path: ['components', 'c-new'],
      value: orbit('c-new', 2),
    });
    expect(s.entities[0]!.components.map((c) => c.id)).toEqual(['c-abc', 'c-f', 'c-new']);
  });
  it('refuses an added item whose id is not the path id', () => {
    expect(() =>
      applySceneOp(base, { op: 'set', id: 'a', path: ['components', 'c-x'], value: orbit('c-y') }),
    ).toThrow(/id/);
  });
  it('refuses an item that would duplicate an id (through a numeric index)', () => {
    expect(() =>
      applySceneOp(base, { op: 'set', id: 'a', path: ['components', 1], value: orbit('c-abc') }),
    ).toThrow(/duplicate component id/);
  });
  it('removes an item: set [components, <id>] without value; undo puts it back in place', () => {
    const s = roundTrip(base, { op: 'set', id: 'a', path: ['components', 'c-abc'] });
    expect(s.entities[0]!.components.map((c) => c.id)).toEqual(['c-f']);
  });
  it('removing an absent item fails', () => {
    expect(() => applySceneOp(base, { op: 'set', id: 'a', path: ['components', 'c-x'] })).toThrow(
      expect.objectContaining({ name: 'SceneOpError' }),
    );
  });
  it('add + remove inside a transaction are one undo step', () => {
    const doc = createSceneDoc(base);
    beginSceneTx(doc, 'Swap');
    applySceneDoc(doc, { op: 'set', id: 'a', path: ['components', 'c-n'], value: orbit('c-n') });
    applySceneDoc(doc, { op: 'set', id: 'a', path: ['components', 'c-abc'] });
    commitSceneTx(doc);
    expect(doc.scene.entities[0]!.components.map((c) => c.id)).toEqual(['c-f', 'c-n']);
    undoSceneDoc(doc);
    expect(doc.scene).toEqual(base);
  });
  it('a Missing component is only removed or put back whole, never edited inside', () => {
    const s = scene(ent('a', [{ id: 'c-w', type: 'wobble', data: { amount: 1 } }]));
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: 'a',
        path: ['components', 'c-w', 'data', 'amount'],
        value: 2,
      }),
    ).toThrow(/Missing/);
    // SA05b: but its enabled flag (a boolean) is switchable
    const off = roundTrip(s, {
      op: 'set',
      id: 'a',
      path: ['components', 'c-w', 'data', 'enabled'],
      value: false,
    });
    expect(off.entities[0]!.components[0]!.data).toEqual({ amount: 1, enabled: false });
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: 'a',
        path: ['components', 'c-w', 'data', 'enabled'],
        value: 'no',
      }),
    ).toThrow(/Missing/);
    const removed = roundTrip(s, { op: 'set', id: 'a', path: ['components', 'c-w'] });
    expect(removed.entities[0]!.components).toEqual([]);
  });
  it('RV01: a whole-item set on an existing Missing component restores only what undo needs', () => {
    const s = scene(ent('a', [{ id: 'c-w', type: 'wobble', data: { amount: 1 } }]));
    const set = (value: unknown) =>
      applySceneOp(s, { op: 'set', id: 'a', path: ['components', 'c-w'], value });
    expect(() => set({ id: 'c-w', type: 'wobble', data: { amount: 99 } })).toThrow(/Missing/);
    expect(() => set({ id: 'c-w', type: 'orbit', data: { amount: 1 } })).toThrow();
    expect(() => set({ id: 'c-w', type: 'wobble', data: { amount: 1, extra: 1 } })).toThrow(
      /Missing/,
    );
    // the same data (with the enabled flag as its inverse leaves it) is accepted
    expect(set({ id: 'c-w', type: 'wobble', data: { amount: 1 } }).scene).toEqual(s);
    const off = set({ id: 'c-w', type: 'wobble', data: { amount: 1, enabled: false } });
    expect(off.scene.entities[0]!.components[0]!.data).toEqual({ amount: 1, enabled: false });
  });
});

describe('migration v4 -> v5', () => {
  const v4 = {
    version: 4,
    entities: [
      {
        id: 'cam',
        name: 'Cam',
        parent: null,
        transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        actor: { type: 'camera', data: { live: null, blend: 1, fov: 40, near: 0.1, far: 100 } },
        components: {
          orbit: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 },
          follow: { target: null, positionLag: 0, rotationLag: 0 },
        },
      },
      {
        id: 'e',
        name: 'E',
        parent: null,
        transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        actor: { type: 'empty', data: {} },
        components: {},
      },
      {
        id: 'post-process',
        name: 'Post Process Volume',
        parent: null,
        transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        actor: { type: 'postProcess', data: {} },
        components: {},
      },
    ],
  };
  it('turns each component map into a list with generated ids, keeping key order', () => {
    const s = migrateSceneV4(v4) as unknown as { version: number; entities: Entity[] };
    expect(s.version).toBe(5);
    expect(s.entities[0]!.components).toEqual([
      { id: 'c-orbit', type: 'orbit', data: v4.entities[0]!.components.orbit },
      { id: 'c-follow', type: 'follow', data: v4.entities[0]!.components.follow },
    ]);
    expect(s.entities[1]!.components).toEqual([]);
    // through v5 -> v6 (V604) the actor goes in front of the list
    const m = migrateScene(v4);
    expect(m.ok && m.from).toBe(4);
    const s6 = (m as { scene: Scene }).scene;
    expect(s6.version).toBe(8);
    expect(s6.entities[0]!.components.map((c) => c.id)).toEqual([
      'c-camera',
      'c-orbit',
      'c-follow',
    ]);
    // pure: the input is unchanged
    expect(Array.isArray(v4.entities[0]!.components)).toBe(false);
  });
  it('is deterministic (the same file reads to the same scene)', () => {
    expect(migrateScene(v4)).toEqual(migrateScene(v4));
  });
  it('a v4 scene reads (migratedFrom 4) and validates as the current version', () => {
    const r = readScene(v4);
    expect(r.ok).toBe(true);
    expect(r.ok && r.migratedFrom).toBe(4);
  });
  it('older versions migrate all the way to the current version', () => {
    const v1 = {
      version: 1,
      entities: [
        {
          id: 'm',
          name: 'M',
          parent: null,
          transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
          components: { mesh: { primitive: 'cube', color: [1, 0, 0] } },
        },
      ],
    };
    const r = readScene(v1);
    expect(r.ok).toBe(true);
    expect(r.ok && r.scene.version).toBe(8);
    expect(r.ok && r.scene.entities.every((e) => Array.isArray(e.components))).toBe(true);
  });
});
