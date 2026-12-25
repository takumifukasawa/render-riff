import { describe, expect, it } from 'vitest';
import {
  applySceneOp,
  applySceneOps,
  createSceneOpError,
  isSceneOpError,
  MAX_SDF_MAP_FILES,
  sceneOpsShapeProblem,
  type Entity,
  type Scene,
  type SceneOp,
} from './index';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  roleTypeOf,
  rot,
  testEntity,
  withRole,
} from './test-builders';

const ent = (id: string, parent: string | null = null): Entity =>
  testEntity({
    id,
    name: id,
    parent,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const ids = (s: Scene) => s.entities.map((e) => `${e.id}<${e.parent ?? '-'}`);
/** Apply `op`, then its inverse: back to `s` (deep equal), and `s` itself never mutated. */
const roundTrip = (s: Scene, op: SceneOp): Scene => {
  const before = JSON.stringify(s);
  const r = applySceneOp(s, op);
  expect(JSON.stringify(s)).toBe(before);
  const back = applySceneOps(r.scene, r.inverse).scene;
  expect(back).toEqual(s);
  return r.scene;
};

describe('set', () => {
  const base = scene(ent('a'), ent('b', 'a'));
  it('sets a nested value and inverts it', () => {
    const s = roundTrip(base, { op: 'set', id: 'b', path: ['transform', 't', 1], value: 2 });
    expect(s.entities[1]!.transform.t).toEqual([0, 2, 0]);
    // untouched entities keep their identity (structural sharing)
    expect(s.entities[0]).toBe(base.entities[0]);
  });
  it('adds a component (new item id) and removes it (value undefined)', () => {
    const add: SceneOp = {
      op: 'set',
      id: 'a',
      path: ['components', 'c-f'],
      value: { id: 'c-f', type: 'follow', data: { target: 'b', positionLag: 0.1, rotationLag: 0 } },
    };
    const s = roundTrip(base, add);
    expect(s.entities[0]!.components).toEqual([
      { id: 'c-f', type: 'follow', data: { target: 'b', positionLag: 0.1, rotationLag: 0 } },
    ]);
    const removed = roundTrip(s, { op: 'set', id: 'a', path: ['components', 'c-f'] });
    expect(removed.entities[0]!.components).toEqual([]);
  });
  it('V604: gives an Empty a primary component (Empty -> Mesh) with one set and inverts it', () => {
    const s = roundTrip(base, {
      op: 'set',
      id: 'a',
      path: ['components', 'c-mesh'],
      value: { id: 'c-mesh', type: 'mesh', data: { kind: 'cube', color: [1, 0, 0] } },
    });
    expect(roleTypeOf(s.entities[0]!)).toBe('mesh');
    roundTrip(s, { op: 'set', id: 'a', path: rolePathOf('mesh', 'color', 2), value: 1 });
  });
  it('V604: a path starting actor is refused, naming the new form', () => {
    for (const path of [['actor'], ['actor', 'data', 'color']])
      expect(() => applySceneOp(base, { op: 'set', id: 'a', path, value: 1 })).toThrow(
        /use components\.<id>\.data\.\.\.; the role is the primary component/,
      );
  });
  it('V604: an added entity with an actor key is refused, naming the new form', () => {
    const v5 = { ...base.entities[0]!, id: 'n', actor: { type: 'empty', data: {} } };
    expect(() => applySceneOp(base, { op: 'add', entities: [v5 as Entity] })).toThrow(
      /add: entity n: actor: use components\.<id>\.data\.\.\.; the role is the primary component/,
    );
  });
  it('sets name and source', () => {
    expect(
      roundTrip(base, { op: 'set', id: 'a', path: ['name'], value: 'Cube' }).entities[0]!.name,
    ).toBe('Cube');
    expect(
      roundTrip(base, { op: 'set', id: 'a', path: ['source'], value: 'prefab:x' }).entities[0]!
        .source,
    ).toBe('prefab:x');
  });
  it('copies the value (later caller mutation does not leak in)', () => {
    const value: [number, number, number] = [1, 2, 3];
    const s = applySceneOp(base, { op: 'set', id: 'a', path: ['transform', 't'], value }).scene;
    value[0] = 99;
    expect(s.entities[0]!.transform.t).toEqual([1, 2, 3]);
  });
  it.each<[string, SceneOp]>([
    ['unknown entity', { op: 'set', id: 'x', path: ['name'], value: 'n' }],
    ['the id', { op: 'set', id: 'a', path: ['id'], value: 'z' }],
    ['the parent (use reparent)', { op: 'set', id: 'b', path: ['parent'], value: null }],
    ['an empty path', { op: 'set', id: 'a', path: [], value: 1 }],
    [
      'a missing intermediate key',
      { op: 'set', id: 'a', path: ['components', 'follow', 'target'], value: 'b' },
    ],
    ['an index out of range', { op: 'set', id: 'a', path: ['transform', 't', 3], value: 1 }],
    ['a string key into an array', { op: 'set', id: 'a', path: ['transform', 't', 'x'], value: 1 }],
    [
      'a value that breaks the shape',
      { op: 'set', id: 'a', path: ['transform', 't', 0], value: 'x' },
    ],
    ['a non-finite number', { op: 'set', id: 'a', path: ['transform', 't', 0], value: Number.NaN }],
    [
      'an actor type as a component',
      { op: 'set', id: 'a', path: ['components', 'mesh'], value: { color: [1, 1, 1] } },
    ],
    ['data of another actor type', { op: 'set', id: 'a', path: ['actor', 'type'], value: 'mesh' }],
    ['an unregistered actor type', { op: 'set', id: 'a', path: ['actor', 'type'], value: 'nope' }],
    ['deleting the actor', { op: 'set', id: 'a', path: ['actor'] }],
    ['a prototype key', { op: 'set', id: 'a', path: ['components', '__proto__'], value: {} }],
    ['deleting a required key', { op: 'set', id: 'a', path: ['transform'] }],
  ])('rejects %s and leaves the scene unchanged', (_what, op) => {
    expect(() => applySceneOp(base, op)).toThrow(expect.objectContaining({ name: 'SceneOpError' }));
  });
  it("R415: refuses a map change that would be the scene's 17th distinct SDF map file", () => {
    const sdf = (id: string, map: string): Entity =>
      withRole(
        ent(id),
        roleSpec('sdf', undefined, { map, size: [0.5, 0.5, 0.5], color: [1, 1, 1] }),
      );
    const s = scene(
      ...Array.from({ length: MAX_SDF_MAP_FILES }, (_, i) => sdf(`s${i}`, `m${i}.glsl`)),
      sdf('x', 'm0.glsl'),
    );
    const set = (id: string, map: string): SceneOp => ({
      op: 'set',
      id,
      path: rolePathOf('sdf', 'map'),
      value: map,
    });
    // a file in use, or replacing the only user of a file, keeps 16
    expect(roleDataOf(applySceneOp(s, set('x', 'm1.glsl')).scene.entities.at(-1)!)['map']).toBe(
      'm1.glsl',
    );
    expect(() => applySceneOp(s, set('s1', 'new.glsl'))).not.toThrow();
    expect(() => applySceneOp(s, set('x', 'new.glsl'))).toThrow(/too many SDF map files/);
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: 'x',
        path: rolePathOf('sdf'),
        value: { map: 'n.glsl', size: [1, 1, 1], color: [1, 1, 1] },
      }),
    ).toThrow(/too many SDF map files/);
  });
});

describe('add', () => {
  it('appends one entity; the inverse removes it', () => {
    const s = roundTrip(scene(ent('a')), { op: 'add', entities: [ent('b', 'a')] });
    expect(ids(s)).toEqual(['a<-', 'b<a']);
  });
  it('inserts a batch at the given final indices (children may come with their parent)', () => {
    const s = roundTrip(scene(ent('a'), ent('b')), {
      op: 'add',
      entities: [ent('x'), ent('y', 'x')],
      at: [0, 2],
    });
    expect(ids(s)).toEqual(['x<-', 'a<-', 'y<x', 'b<-']);
  });
  it.each<[string, SceneOp]>([
    ['a duplicate id', { op: 'add', entities: [ent('a')] }],
    ['a duplicate inside the batch', { op: 'add', entities: [ent('x'), ent('x')] }],
    ['a missing parent', { op: 'add', entities: [ent('x', 'nope')] }],
    ['a cycle inside the batch', { op: 'add', entities: [ent('x', 'y'), ent('y', 'x')] }],
    ['indices not ascending', { op: 'add', entities: [ent('x'), ent('y')], at: [1, 0] }],
    ['an index out of range', { op: 'add', entities: [ent('x')], at: [5] }],
    ['an invalid entity', { op: 'add', entities: [{ ...ent('x'), name: 3 } as unknown as Entity] }],
    ['an empty batch', { op: 'add', entities: [] }],
  ])('rejects %s', (_what, op) => {
    expect(() => applySceneOp(scene(ent('a')), op)).toThrow(
      expect.objectContaining({ name: 'SceneOpError' }),
    );
  });
  it('rejects an id reserved by the other layer', () => {
    expect(() =>
      applySceneOp(scene(), { op: 'add', entities: [ent('r')] }, { reserved: (id) => id === 'r' }),
    ).toThrow(/already exists/);
  });
});

describe('remove', () => {
  const base = scene(ent('a'), ent('k'), ent('b', 'a'), ent('c', 'b'), ent('d'));
  it('removes the subtree; the inverse restores every entity at its index', () => {
    const s = roundTrip(base, { op: 'remove', id: 'a' });
    expect(ids(s)).toEqual(['k<-', 'd<-']);
  });
  it('removes a leaf', () => {
    expect(ids(roundTrip(base, { op: 'remove', id: 'c' }))).toEqual(['a<-', 'k<-', 'b<a', 'd<-']);
  });
  it('rejects an unknown id', () => {
    expect(() => applySceneOp(base, { op: 'remove', id: 'x' })).toThrow(
      expect.objectContaining({ name: 'SceneOpError' }),
    );
  });
});

describe('reparent', () => {
  const base = scene(ent('a'), ent('b', 'a'), ent('c', 'b'), ent('d'));
  it('moves under a new parent and keeps the index by default', () => {
    expect(ids(roundTrip(base, { op: 'reparent', id: 'b', parent: 'd' }))).toEqual([
      'a<-',
      'b<d',
      'c<b',
      'd<-',
    ]);
  });
  it('moves to a root at a given final index', () => {
    expect(ids(roundTrip(base, { op: 'reparent', id: 'c', parent: null, index: 0 }))).toEqual([
      'c<-',
      'a<-',
      'b<a',
      'd<-',
    ]);
  });
  it.each<[string, SceneOp]>([
    ['itself as parent', { op: 'reparent', id: 'a', parent: 'a' }],
    ['a descendant as parent (cycle)', { op: 'reparent', id: 'a', parent: 'c' }],
    ['an unknown parent', { op: 'reparent', id: 'a', parent: 'x' }],
    ['an unknown entity', { op: 'reparent', id: 'x', parent: null }],
    ['an index out of range', { op: 'reparent', id: 'a', parent: null, index: 4 }],
  ])('rejects %s', (_what, op) => {
    expect(() => applySceneOp(base, op)).toThrow(expect.objectContaining({ name: 'SceneOpError' }));
  });
});

describe('applySceneOps', () => {
  it('is all or nothing', () => {
    const s = scene(ent('a'));
    expect(() =>
      applySceneOps(s, [
        { op: 'add', entities: [ent('b')] },
        { op: 'remove', id: 'nope' },
      ]),
    ).toThrow(expect.objectContaining({ name: 'SceneOpError' }));
    expect(ids(s)).toEqual(['a<-']);
  });
  it('returns the inverse in apply order', () => {
    const s = scene(ent('a'));
    const r = applySceneOps(s, [
      { op: 'add', entities: [ent('b')] },
      { op: 'reparent', id: 'b', parent: 'a' },
      { op: 'set', id: 'b', path: ['name'], value: 'B' },
    ]);
    expect(applySceneOps(r.scene, r.inverse).scene).toEqual(s);
  });
});

describe('sceneOpsShapeProblem (AI03)', () => {
  it('accepts well-formed ops', () => {
    expect(
      sceneOpsShapeProblem([
        { op: 'set', id: 'a', path: ['transform', 't', 0], value: 1 },
        { op: 'remove', id: 'a' },
        { op: 'reparent', id: 'a', parent: null, index: 0 },
        { op: 'add', entities: [{}], at: [0] },
      ]),
    ).toBeNull();
  });

  it('refuses a key an op does not take, by name (AF1)', () => {
    const at = (op: Record<string, unknown>) => sceneOpsShapeProblem([op]);
    expect(at({ op: 'set', id: 'a', path: ['name'], val: 1 })).toEqual({
      path: ['ops', 0, 'val'],
      message: 'set does not take "val" (keys: op, id, path, value)',
    });
    for (const op of [
      { op: 'add', entities: [{}], index: 0 },
      { op: 'remove', id: 'a', index: 0 },
      { op: 'reparent', id: 'a', parent: null, index: 0, at: 1 },
    ])
      expect(at(op)?.message).toMatch(/does not take "(index|at)"/);
    // documented: a set without value deletes the key
    expect(at({ op: 'set', id: 'a', path: ['source'] })).toBeNull();
  });

  it('names the path of the first problem', () => {
    expect(sceneOpsShapeProblem('x')).toEqual({ path: ['ops'], message: 'ops must be an array' });
    expect(sceneOpsShapeProblem([])).toMatchObject({ path: ['ops'] });
    expect(sceneOpsShapeProblem([{ op: 'remove', id: 'a' }, 3])).toMatchObject({
      path: ['ops', 1],
    });
    expect(sceneOpsShapeProblem([{ op: 'nope' }])).toMatchObject({ path: ['ops', 0, 'op'] });
    expect(sceneOpsShapeProblem([{ op: 'set', id: 'a', path: [] }])).toMatchObject({
      path: ['ops', 0, 'path'],
    });
    expect(sceneOpsShapeProblem([{ op: 'set', id: 'a', path: [1.5] }])).toMatchObject({
      path: ['ops', 0, 'path'],
    });
    expect(sceneOpsShapeProblem([{ op: 'reparent', id: 'a', parent: 4 }])).toMatchObject({
      path: ['ops', 0, 'parent'],
    });
    expect(sceneOpsShapeProblem([{ op: 'add', entities: [] }])).toMatchObject({
      path: ['ops', 0, 'entities'],
    });
  });
});

describe('SceneOpError', () => {
  it('factory and guard', () => {
    const e = createSceneOpError('nope');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('SceneOpError');
    expect(e.message).toBe('nope');
    expect(typeof e.stack).toBe('string');
    expect(isSceneOpError(e)).toBe(true);
    expect(isSceneOpError(new Error('nope'))).toBe(false);
    expect(isSceneOpError('SceneOpError')).toBe(false);
  });
});
