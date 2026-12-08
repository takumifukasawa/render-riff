import { describe, expect, it } from 'vitest';
import {
  actorData,
  composeTRS,
  createCoreRegistry,
  findByActor,
  findByPrimary,
  localMatrix,
  primaryData,
  primaryDataPath,
  roleOf,
  rotationFromQuat,
  rotationQuat,
  type Entity,
  type Quat,
  type Scene,
} from './index';

const ent = (id: string, actor: Entity['actor']): Entity => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor,
  components: [],
});

const registry = createCoreRegistry();
const sun = ent('sun', {
  type: 'light',
  sub: 'directional',
  data: { color: [1, 1, 1], intensity: 2 },
});
const cube = ent('cube', { type: 'mesh', sub: 'cube', data: { color: [0.5, 0.5, 0.5] } });
const group = ent('group', { type: 'empty', data: {} });
const alien = ent('alien', { type: 'alienThing', data: { x: 1 } });
const scene: Scene = { version: 5, entities: [sun, group, cube, alien] };

describe('roleOf', () => {
  it('names the primary type and its sub-type', () => {
    expect(roleOf(sun, registry)).toEqual({ kind: 'primary', type: 'light', sub: 'directional' });
    expect(roleOf(cube, registry)).toEqual({ kind: 'primary', type: 'mesh', sub: 'cube' });
  });
  it('omits sub when the type has none', () => {
    const cam = ent('cam', { type: 'camera', data: {} });
    expect(roleOf(cam, registry)).toEqual({ kind: 'primary', type: 'camera' });
  });
  it('reports an Empty', () => {
    expect(roleOf(group, registry)).toEqual({ kind: 'empty' });
    expect(roleOf(group)).toEqual({ kind: 'empty' });
  });
  it('reports a type the registry does not know as Missing', () => {
    expect(roleOf(alien, registry)).toEqual({ kind: 'missing', type: 'alienThing' });
  });
  it('without a registry, counts every type as known', () => {
    expect(roleOf(alien)).toEqual({ kind: 'primary', type: 'alienThing' });
  });
});

describe('primaryData / primaryDataPath', () => {
  it('returns the role data object itself', () => {
    expect(primaryData(sun)).toBe(sun.actor.data);
    expect(primaryData(alien)).toBe(alien.actor.data);
  });
  it('an Empty has no data', () => {
    expect(primaryData(group)).toBeUndefined();
  });
  it('with a type, returns the data only when the primary is of that type', () => {
    expect(primaryData(sun, 'light')).toBe(sun.actor.data);
    expect(primaryData(sun, 'mesh')).toBeUndefined();
    expect(primaryData(sun, 'light')?.intensity).toBe(2);
  });
  it('builds the op path to a key of the role data (v5: actor.data)', () => {
    expect(primaryDataPath(sun, 'intensity')).toEqual(['actor', 'data', 'intensity']);
    expect(primaryDataPath(sun, 'bloom', 'intensity')).toEqual([
      'actor',
      'data',
      'bloom',
      'intensity',
    ]);
    expect(primaryDataPath(sun)).toEqual(['actor', 'data']);
  });
});

describe('findByPrimary', () => {
  it('lists entities of the primary type with data and sub, in scene order', () => {
    const second = ent('sun2', {
      type: 'light',
      sub: 'point',
      data: { color: [1, 0, 0], intensity: 1 },
    });
    const s: Scene = { version: 5, entities: [sun, cube, second] };
    expect(findByPrimary(s, 'light')).toEqual([
      { entity: sun, data: sun.actor.data, sub: 'directional' },
      { entity: second, data: second.actor.data, sub: 'point' },
    ]);
    expect(findByPrimary(scene, 'alienThing').map((x) => x.entity.id)).toEqual(['alien']);
    expect(findByPrimary(scene, 'empty')).toEqual([]);
  });
  it('the old names stay as thin wrappers', () => {
    expect(findByActor(scene, 'mesh')).toEqual(findByPrimary(scene, 'mesh'));
    expect(actorData(sun, 'light')).toBe(primaryData(sun, 'light'));
    expect(actorData(sun, 'mesh')).toBeUndefined();
  });
});

describe('rotation helpers (v5: stored as a quaternion)', () => {
  const h = Math.SQRT1_2;
  const q: Quat = [0, h, 0, h];
  it('rotationQuat reads the stored rotation as a quaternion', () => {
    expect(rotationQuat({ t: [0, 0, 0], r: q, s: [1, 1, 1] })).toEqual(q);
  });
  it('rotationFromQuat returns the value to store (near ignored for now)', () => {
    expect(rotationFromQuat(q)).toEqual(q);
    expect(rotationFromQuat(q, [0, 0, 0, 1])).toEqual(q);
    const stored = rotationFromQuat(q);
    expect(stored).not.toBe(q);
  });
  it('localMatrix builds from rotationQuat', () => {
    const tr = {
      t: [1, 2, 3] as [number, number, number],
      r: q,
      s: [2, 2, 2] as [number, number, number],
    };
    expect(Array.from(localMatrix(tr))).toEqual(
      Array.from(composeTRS(tr.t, rotationQuat(tr), tr.s)),
    );
  });
});
