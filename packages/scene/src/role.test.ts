import { describe, expect, it } from 'vitest';
import {
  composeTRS,
  createCoreRegistry,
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

const ent = (id: string, components: Entity['components']): Entity => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components,
});
const item = (type: string, data: Record<string, unknown>, id = `c-${type}`) => ({
  id,
  type,
  data,
});

const registry = createCoreRegistry();
const orbit = item('orbit', { target: null, distance: 1, yaw: 0, pitch: 0, lag: 0 });
const sun = ent('sun', [item('light', { kind: 'directional', color: [1, 1, 1], intensity: 2 })]);
const cube = ent('cube', [item('mesh', { kind: 'cube', color: [0.5, 0.5, 0.5] })]);
const group = ent('group', [orbit]);
const alien = ent('alien', [orbit, item('alienThing', { x: 1 })]);
const scene: Scene = { version: 7, entities: [sun, group, cube, alien] };

describe('roleOf (V604: the primary component)', () => {
  it('names the primary type, its component id and its kind (data.kind)', () => {
    expect(roleOf(sun, registry)).toEqual({
      kind: 'primary',
      type: 'light',
      id: 'c-light',
      sub: 'directional',
    });
    expect(roleOf(cube, registry)).toEqual({
      kind: 'primary',
      type: 'mesh',
      id: 'c-mesh',
      sub: 'cube',
    });
  });
  it('omits the kind when the type has none (a stray data.kind is not one)', () => {
    const cam = ent('cam', [item('camera', { kind: 'x' }, 'c-1')]);
    expect(roleOf(cam, registry)).toEqual({ kind: 'primary', type: 'camera', id: 'c-1' });
  });
  it('the primary is the first registered-primary component, wherever it is in the list', () => {
    const e = ent('e', [orbit, item('alienThing', {}), item('grid', { enabled: true })]);
    expect(roleOf(e, registry)).toEqual({ kind: 'primary', type: 'grid', id: 'c-grid' });
  });
  it('reports an Empty (no primary component; other registered components only)', () => {
    expect(roleOf(group, registry)).toEqual({ kind: 'empty' });
    expect(roleOf(group)).toEqual({ kind: 'empty' });
    expect(roleOf(ent('bare', []))).toEqual({ kind: 'empty' });
  });
  it('no registered primary but a Missing component: a Missing role named by that component', () => {
    expect(roleOf(alien, registry)).toEqual({
      kind: 'missing',
      type: 'alienThing',
      id: 'c-alienThing',
    });
  });
  it('defaults to the app-wide registry (the core types)', () => {
    expect(roleOf(sun)).toEqual(roleOf(sun, registry));
    expect(roleOf(alien)).toEqual({ kind: 'missing', type: 'alienThing', id: 'c-alienThing' });
  });
});

describe('primaryData / primaryDataPath', () => {
  it("returns the role data object itself (the Missing component's for a Missing role)", () => {
    expect(primaryData(sun)).toBe(sun.components[0]!.data);
    expect(primaryData(alien)).toBe(alien.components[1]!.data);
  });
  it('an Empty has no data', () => {
    expect(primaryData(group)).toBeUndefined();
  });
  it('with a type, returns the data only when the primary is of that type', () => {
    expect(primaryData(sun, 'light')).toBe(sun.components[0]!.data);
    expect(primaryData(sun, 'mesh')).toBeUndefined();
    expect(primaryData(sun, 'light')?.intensity).toBe(2);
  });
  it('builds the op path to a key of the role data (components.<primary id>.data)', () => {
    expect(primaryDataPath(sun, 'intensity')).toEqual([
      'components',
      'c-light',
      'data',
      'intensity',
    ]);
    expect(primaryDataPath(sun, 'bloom', 'intensity')).toEqual([
      'components',
      'c-light',
      'data',
      'bloom',
      'intensity',
    ]);
    expect(primaryDataPath(sun)).toEqual(['components', 'c-light', 'data']);
    expect(() => primaryDataPath(group, 'x')).toThrow(/no primary component/);
  });
});

describe('findByPrimary', () => {
  it('lists entities of the primary type with data and kind, in scene order', () => {
    const second = ent('sun2', [item('light', { kind: 'point', color: [1, 0, 0], intensity: 1 })]);
    const s: Scene = { version: 7, entities: [sun, cube, second] };
    expect(findByPrimary(s, 'light')).toEqual([
      { entity: sun, data: sun.components[0]!.data, sub: 'directional' },
      { entity: second, data: second.components[0]!.data, sub: 'point' },
    ]);
    expect(findByPrimary(scene, 'alienThing').map((x) => x.entity.id)).toEqual(['alien']);
    expect(findByPrimary(scene, 'orbit')).toEqual([]);
  });
});

describe('rotation helpers (V605: stored as Euler degrees, YXZ)', () => {
  const h = Math.SQRT1_2;
  const q: Quat = [0, h, 0, h]; // +90 about Y
  it('rotationQuat reads the stored degrees as a quaternion', () => {
    const got = rotationQuat({ t: [0, 0, 0], r: [0, 90, 0], s: [1, 1, 1] });
    got.forEach((v, i) => expect(v).toBeCloseTo(q[i]!, 12));
  });
  it('rotationFromQuat returns the degrees to store (principal, or nearest near)', () => {
    expect(rotationFromQuat(q)).toEqual([0, 90, 0]);
    expect(rotationFromQuat(q, [0, 440, 0])).toEqual([0, 450, 0]);
  });
  it('localMatrix builds from rotationQuat', () => {
    const tr = {
      t: [1, 2, 3] as [number, number, number],
      r: [10, 20, 30] as [number, number, number],
      s: [2, 2, 2] as [number, number, number],
    };
    expect(Array.from(localMatrix(tr))).toEqual(
      Array.from(composeTRS(tr.t, rotationQuat(tr), tr.s)),
    );
  });
});
