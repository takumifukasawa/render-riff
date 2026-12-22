/**
 * SA07: marks and `keptOps` (what Stop writes to the authored scene).
 */
import { describe, expect, it } from 'vitest';
import {
  applySceneOp,
  effective,
  isKept,
  keptOps,
  withKeepMark,
  type Entity,
  type Scene,
} from './index';
import { rolePathOf, rot, testEntity } from './test-builders';

const ORBIT = { target: null, distance: 1, yaw: 0, pitch: 0, lag: 0 };
const mesh = (id: string, x = 0): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [x, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 1, 1] },
    components: [{ id: 'c-1', type: 'orbit', data: { ...ORBIT, enabled: false } }],
  });
const scene = (...e: Entity[]): Scene => ({ version: 8, entities: e });
const set = (s: Scene, id: string, path: (string | number)[], value: unknown): Scene =>
  applySceneOp(s, { op: 'set', id, path, value }).scene;

describe('marks', () => {
  it('toggle, add and remove', () => {
    const m = { id: 'a', path: ['transform', 't'] };
    const one = withKeepMark([], m);
    expect(isKept(one, m)).toBe(true);
    expect(withKeepMark(one, m, true)).toBe(one);
    expect(withKeepMark(one, m)).toEqual([]);
    expect(withKeepMark(one, { id: 'a', path: ['transform', 'r'] }, false)).toBe(one);
  });
});

describe('keptOps', () => {
  const authored = scene(mesh('a'), mesh('b'));

  it('writes a Play-time edit of a marked value, leaves unmarked edits out', () => {
    let played = set(authored, 'a', rolePathOf('mesh', 'color'), [0, 1, 0]);
    played = set(played, 'b', ['transform', 't'], [5, 0, 0]);
    const r = keptOps(authored, played, [{ id: 'a', path: rolePathOf('mesh', 'color') }]);
    expect(r.skipped).toEqual([]);
    expect(r.ops).toEqual([
      { op: 'set', id: 'a', path: rolePathOf('mesh', 'color'), value: [0, 1, 0] },
    ]);
  });

  it('a driven value comes from the effective scene (patch applied)', () => {
    const played = effective(authored, { a: { transform: { t: [3, 2, 1] } } });
    const r = keptOps(authored, played, [{ id: 'a', path: ['transform', 't'] }]);
    expect(r.ops).toEqual([{ op: 'set', id: 'a', path: ['transform', 't'], value: [3, 2, 1] }]);
  });

  it('component values by component id, and a whole data object', () => {
    const played = set(authored, 'a', ['components', 'c-1', 'data', 'distance'], 7);
    const r = keptOps(authored, played, [
      { id: 'a', path: ['components', 'c-1', 'data'] },
      { id: 'b', path: ['components', 'c-1', 'data', 'distance'] },
    ]);
    expect(r.ops).toEqual([
      {
        op: 'set',
        id: 'a',
        path: ['components', 'c-1', 'data'],
        value: { ...ORBIT, enabled: false, distance: 7 },
      },
    ]);
    // the written ops apply on the authored scene
    let out = authored;
    for (const op of r.ops) out = applySceneOp(out, op).scene;
    expect(out.entities[0]!.components.find((c) => c.id === 'c-1')!.data).toEqual({
      ...ORBIT,
      enabled: false,
      distance: 7,
    });
  });

  it('unchanged values write nothing; a removed key deletes it', () => {
    const played = scene(mesh('a'), {
      ...mesh('b'),
      components: [{ id: 'c-1', type: 'orbit', data: ORBIT }],
    });
    const r = keptOps(authored, played, [
      { id: 'a', path: ['transform', 't'] },
      { id: 'b', path: ['components', 'c-1', 'data', 'enabled'] },
    ]);
    expect(r.ops).toEqual([{ op: 'set', id: 'b', path: ['components', 'c-1', 'data', 'enabled'] }]);
  });

  it('VI2: a VFX override made or reverted in Play: its objects come and go with it', () => {
    const lane = (data: object): Scene =>
      scene(
        testEntity({
          id: 'p',
          name: 'p',
          parent: null,
          role: 'particles',
          data: { lane: 'fx', ...data },
          components: [],
        }),
      );
    const at = (...keys: string[]) => ({
      id: 'p',
      path: rolePathOf('particles', 'params', ...keys),
    });
    const keep = (from: Scene, to: Scene, ...marks: ReturnType<typeof at>[]) => {
      const r = keptOps(from, to, marks);
      expect(r.skipped).toEqual([]);
      return r.ops.reduce((s, op) => applySceneOp(s, op).scene, from);
    };
    const none = lane({});
    const r = lane({ params: { color: { r: 4 } } });
    const rg = lane({ params: { color: { r: 4, g: 1 } } });
    // the unmarked g is not kept; both marked: the second joins the object the first one made
    expect(keep(none, rg, at('color', 'r'))).toEqual(r);
    expect(keep(none, rg, at('color', 'r'), at('color', 'g'))).toEqual(rg);
    expect(keep(r, none, at('color', 'r'))).toEqual(none);
    expect(keep(rg, none, at('color', 'g'))).toEqual(r);
  });

  it('skips entities and components that are not in the authored scene', () => {
    const played = scene(mesh('a', 9), mesh('b'), mesh('new', 1));
    const r = keptOps(authored, played, [
      { id: 'new', path: ['transform', 't'] },
      { id: 'gone', path: ['transform', 't'] },
      { id: 'a', path: ['components', 'c-9', 'data', 'distance'] },
      { id: 'a', path: ['transform', 't'] },
    ]);
    expect(r.skipped.map((m) => m.id)).toEqual(['new', 'gone']);
    expect(r.ops).toHaveLength(1);
  });
});
