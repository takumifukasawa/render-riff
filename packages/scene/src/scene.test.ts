import { describe, expect, it } from 'vitest';
import {
  buildIndex,
  composeTRS,
  findByActor,
  findByComponent,
  traverse,
  worldMatrices,
  type Entity,
  type Scene,
  createBehaviourRegistry,
  registerBehaviour,
  createBehaviourRunner,
  fixedUpdateBehaviours,
  updateBehaviours,
  setBehaviourScene,
} from './index';

const ent = (
  id: string,
  parent: string | null,
  t: [number, number, number] = [0, 0, 0],
): Entity => ({
  id,
  name: id,
  parent,
  transform: { t, r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'empty', data: {} },
  components: [],
});
const scene = (entities: Entity[]): Scene => ({ version: 5, entities });

describe('hierarchy', () => {
  it('indexes children and orders parents first', () => {
    const s = scene([ent('b', 'a'), ent('a', null), ent('c', 'b')]);
    const idx = buildIndex(s);
    expect(idx.roots.map((e) => e.id)).toEqual(['a']);
    expect(traverse(idx).map((e) => e.id)).toEqual(['a', 'b', 'c']);
  });
  it('composes world matrices (translation, rotation, scale, column-major)', () => {
    const half = Math.SQRT1_2;
    const a = ent('a', null, [1, 0, 0]);
    a.transform.r = [0, half, 0, half]; // +90 deg about Y
    a.transform.s = [2, 2, 2];
    const b = ent('b', 'a', [0, 0, 1]);
    const w = worldMatrices(scene([a, b])).get('b')!;
    expect(w).toBeInstanceOf(Float32Array);
    // b's origin: a.T + a.R * (a.S * (0,0,1)) = (1,0,0) + (2,0,0) = (3,0,0)
    expect(w[12]).toBeCloseTo(3);
    expect(w[13]).toBeCloseTo(0);
    expect(w[14]).toBeCloseTo(0);
    // col 0 = world X axis of b scaled by 2: R_y(90) * x = (0,0,-1)
    expect(w[2]).toBeCloseTo(-2);
  });
  it('identity rotation gives plain TRS', () => {
    const m = composeTRS([1, 2, 3], [0, 0, 0, 1], [2, 3, 4]);
    expect([m[0], m[5], m[10], m[12], m[13], m[14], m[15]]).toEqual([2, 3, 4, 1, 2, 3, 1]);
  });
  it('finds by actor type (A401) and by component type', () => {
    const a = ent('a', null);
    a.actor = {
      type: 'light',
      sub: 'point',
      data: { color: [1, 1, 1], intensity: { param: 'scene.lightGain' } },
    };
    const b = ent('b', null);
    b.components.push({
      id: 'c-camera',
      type: 'camera',
      data: { fov: 1, near: 0.1, far: 100, role: 'game' },
    });
    const found = findByActor(scene([a, b]), 'light');
    expect(found.map((f) => [f.entity.id, f.sub])).toEqual([['a', 'point']]);
    expect(findByComponent(scene([a, b]), 'camera').map((f) => f.entity.id)).toEqual(['b']);
  });
  it('scene state round-trips through JSON', () => {
    const a = ent('a', null);
    a.components.push({
      id: 'c-camera',
      type: 'camera',
      data: { fov: 1, near: 0.1, far: 100, role: 'game' },
    });
    const s = scene([a]);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});

describe('behaviour runner', () => {
  it('start once, fixedUpdate per step, update per frame; for the actor type and components', () => {
    const calls: string[] = [];
    const reg = createBehaviourRegistry<{ tag: string }>();
    registerBehaviour(reg, 'mesh', {
      start: (c, e) => calls.push(`start ${e.id} ${c.services.tag}`),
      fixedUpdate: (_c, e, _m, dt) => calls.push(`fixed ${e.id} ${dt}`),
      update: (_c, e, _m, t, d) => calls.push(`update ${e.id} ${t} ${d}`),
    });
    registerBehaviour(reg, 'spin', {
      update: (_c, e, d) => calls.push(`spin ${e.id} ${String(d['rate'])}`),
    });
    const a = ent('a', null);
    a.actor = { type: 'mesh', sub: 'cube', data: { color: [1, 1, 1] } };
    a.components.push({ id: 'c-spin', type: 'spin', data: { rate: 2 } });
    const b = ent('b', null); // an empty actor: no behaviour
    const r = createBehaviourRunner(reg, scene([a, b]), { tag: 'x' });
    fixedUpdateBehaviours(r, 0.5);
    fixedUpdateBehaviours(r, 0.5);
    updateBehaviours(r, 1, 0.1);
    expect(calls).toEqual([
      'start a x',
      'fixed a 0.5',
      'fixed a 0.5',
      'update a 1 0.1',
      'spin a 2',
    ]);
  });
  it('re-starts an entity that was removed and added again', () => {
    const calls: string[] = [];
    const reg = createBehaviourRegistry();
    registerBehaviour(reg, 'mesh', { start: (_c, e) => calls.push(e.id) });
    const a = ent('a', null);
    a.actor = { type: 'mesh', sub: 'cube', data: { color: [1, 1, 1] } };
    const r = createBehaviourRunner(reg, scene([a]), undefined);
    updateBehaviours(r, 0, 0);
    setBehaviourScene(r, scene([]));
    setBehaviourScene(r, scene([a]));
    updateBehaviours(r, 0, 0);
    expect(calls).toEqual(['a', 'a']);
  });
});
