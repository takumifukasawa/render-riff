// SC04: the move gizmo against the editor's scene document: what it is on (authored only), what
// a click picks (mesh entities), a move = one undo step with the child's LOCAL position written
// under a transformed parent, Escape (cancel) restores, a click without movement records nothing.
import { describe, expect, it } from 'vitest';
import type { Entity, Scene } from '@render-riff/scene';
import { applyEditorScene, createEditorScene, undoEditorScene } from '../scene/scene-store';
import { cubeEntity, sdfEntity } from '../scene/scene-tree';
import { pickEntity, WORLD_BASIS, xformPoint, type Ray, type V3 } from './gizmo-math';
import { SCALE, type ScaleLayout } from './scale-math';
import { quatAxisAngle, quatMul } from './rotate-math';
import type { FreeSphere } from './free-rotate-math';
import type { ViewCamera } from './gizmo-math';
import type { RingLayout } from './rotate-math';
import {
  beginGizmoFreeRotate,
  beginGizmoMove,
  beginGizmoRotate,
  beginGizmoScale,
  gizmoTargetOf,
  highlightOf,
  pickablesOf,
  sceneWorlds,
} from './gizmo-scene';
import {
  quatOf,
  roleSpec,
  rot,
  rotQuat,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const down = (x: number, z: number): Ray => ({ o: [x, 10, z], d: [0, -1, 0] });
const q = Math.SQRT1_2;

function setup() {
  const parent: Entity = {
    ...cubeEntity('p', 'Parent', null),
    transform: { t: [1, 0, 0], r: rotQuat(0, q, 0, q), s: [2, 2, 2] }, // 90 deg about +y, x2
  };
  const child: Entity = {
    ...cubeEntity('c', 'Child', 'p'),
    transform: { t: [0.5, 0, 0], r: rot(), s: [1, 1, 1] },
  };
  const empty: Entity = testEntity({
    id: 'g',
    name: 'Grid',
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'grid',
    data: { enabled: true },
    components: [],
  });
  const store = createEditorScene('main', scene(parent, child, empty));
  return { store };
}

describe('gizmo on the scene document (SC04)', () => {
  it('targets authored entities only; picks mesh entities of both layers', () => {
    const { store } = setup();
    const rt: Entity = {
      ...cubeEntity('r', 'Runtime', null),
      transform: { t: [5, 0, 0], r: rot(), s: [1, 1, 1] },
    };
    applyEditorScene(store, { op: 'add', entities: [rt] }, 'runtime');
    const { scene: s, runtime } = store.doc;
    const worlds = sceneWorlds(s, runtime);
    // the child's world position: parent (1,0,0) + R(90 y) * 2 * (0.5,0,0) = (1, 0, -1)
    const t = gizmoTargetOf(s, worlds, 'c', 'world')!;
    expect(t.position.map((v) => +v.toFixed(5))).toEqual([1, 0, -1]);
    expect(t.basis).toBe(WORLD_BASIS);
    expect(t.box).toBe(true);
    expect(gizmoTargetOf(s, worlds, 'r', 'world')).toBeNull(); // runtime: not movable
    expect(gizmoTargetOf(s, worlds, null, 'world')).toBeNull();
    expect(gizmoTargetOf(s, worlds, 'g', 'world')!.box).toBe(false);
    expect(highlightOf(s, runtime, worlds, 'r')).not.toBeNull(); // runtime: highlighted
    expect(highlightOf(s, runtime, worlds, 'g')).toBeNull(); // no mesh: no box
    expect(pickablesOf(s, runtime, worlds).map((p) => p.id)).toEqual(['p', 'c', 'r']);
  });

  it('picks SDF objects by their proxy box (half extents x world, R412); disabled ones are not picked', () => {
    const sdf = (id: string, x: number, enabled?: boolean): Entity =>
      withRole(
        { ...sdfEntity(id, id, null), transform: { t: [x, 0, 0], r: rot(), s: [2, 1, 1] } },
        roleSpec('sdf', undefined, {
          map: 'sphere.glsl',
          size: [0.25, 0.5, 0.5],
          color: [1, 1, 1],
          ...(enabled === undefined ? {} : { enabled }),
        }),
      );
    const store = createEditorScene('main', scene(sdf('s', 0), sdf('off', 4, false)));
    const { scene: sc, runtime } = store.doc;
    const worlds = sceneWorlds(sc, runtime);
    const items = pickablesOf(sc, runtime, worlds);
    expect(items.map((p) => p.id)).toEqual(['s']);
    // world x extent = scale 2 x half size 0.25 = +-0.5: x 0.45 hits, x 0.55 misses
    expect(pickEntity(down(0.45, 0), items)?.id).toBe('s');
    expect(pickEntity(down(0.55, 0), items)).toBeNull();
    expect(pickEntity(down(0, 0.45), items)?.id).toBe('s');
    expect(pickEntity(down(4, 0), items)).toBeNull();
    // the selection box is the proxy box too, and the gizmo shows it
    const hl = highlightOf(sc, runtime, worlds, 's')!;
    expect(xformPoint(hl, [0.5, 0.5, 0.5]).map((v) => +v.toFixed(5))).toEqual([0.5, 0.5, 0.5]);
    expect(gizmoTargetOf(sc, worlds, 's', 'world')!.box).toBe(true);
  });

  it('SC1: a mesh that is switched off is not drawn, so it is not picked and has no box', () => {
    const cube = (id: string, y: number, enabled?: boolean): Entity =>
      withRole(
        { ...cubeEntity(id, id, null), transform: { t: [0, y, 0], r: rot(), s: [1, 1, 1] } },
        roleSpec('mesh', 'cube', enabled === undefined ? {} : { enabled }),
      );
    const store = createEditorScene('main', scene(cube('off', 3, false), cube('on', 0)));
    const { scene: sc, runtime } = store.doc;
    const worlds = sceneWorlds(sc, runtime);
    const items = pickablesOf(sc, runtime, worlds);
    expect(items.map((p) => p.id)).toEqual(['on']);
    expect(pickEntity(down(0, 0), items)?.id).toBe('on'); // `off` is in front of it
    expect(highlightOf(sc, runtime, worlds, 'off')).toBeNull();
    expect(gizmoTargetOf(sc, worlds, 'off', 'world')).toMatchObject({ id: 'off', box: false });
  });

  it('M1a: a low object on a floor plane is picked, the floor beside it; a sphere by its shape', () => {
    const mesh = (id: string, kind: string, t: V3, s: V3): Entity =>
      withRole(
        { ...cubeEntity(id, id, null), transform: { t, r: rot(), s } },
        roleSpec('mesh', kind, { color: [1, 1, 1] }),
      );
    const store = createEditorScene(
      'main',
      scene(
        mesh('floor', 'plane', [0, 0, 0], [10, 10, 10]),
        mesh('low', 'cube', [0, 0.05, 0], [1, 0.1, 1]),
        mesh('ball', 'sphere', [3, 0.5, 0], [1, 1, 1]),
      ),
    );
    const { scene: sc, runtime } = store.doc;
    const worlds = sceneWorlds(sc, runtime);
    const items = pickablesOf(sc, runtime, worlds);
    const slanted = (x: number): Ray => ({ o: [x, 3, 4], d: [0, -0.6, -0.8] }); // meets y = 0 at z 0
    for (const ray of [down, slanted]) {
      expect(pickEntity(ray(0.2, 0), items)?.id).toBe('low');
      expect(pickEntity(ray(-2, 0), items)?.id).toBe('floor');
      expect(pickEntity(ray(3, 0), items)?.id).toBe('ball');
    }
    // the corner of the ball's box is not the ball
    expect(pickEntity(down(3.45, 0.45), items)?.id).toBe('floor');
    // from below too (the plane is drawn from both sides); beside it nothing
    expect(pickEntity({ o: [-2, -5, 0], d: [0, 1, 0] }, items)?.id).toBe('floor');
    expect(pickEntity(down(6, 0), items)).toBeNull();
    expect(gizmoTargetOf(sc, worlds, 'floor', 'world')!.box).toBe(true);
  });

  it('X drag of a child under a rotated, scaled parent: world x moves, local t written; one undo step', () => {
    const { store } = setup();
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'c', 'world')!;
    const undo0 = store.doc.undo.length;
    const m = beginGizmoMove(store, t, 'x', down(1, -1), worlds)!;
    m.update(down(1.5, -1), null);
    m.update(down(2, -1), null); // +1 in world x
    m.end();
    expect(store.doc.undo.length).toBe(undo0 + 1);
    const c = store.doc.scene.entities.find((e) => e.id === 'c')!;
    const w2 = sceneWorlds(store.doc.scene, store.doc.runtime).get('c')!;
    const pos: V3 = [w2[12]!, w2[13]!, w2[14]!];
    expect(pos.map((v) => +v.toFixed(5))).toEqual([2, 0, -1]);
    // local: inverse parent: world +x = parent's local +z / 2
    expect(c.transform.t.map((v) => +v.toFixed(5))).toEqual([0.5, 0, 0.5]);
    // and it is the parent's inverse applied to the world position
    const p = worlds.get('p')!;
    expect(xformPoint(p, c.transform.t as V3).map((v) => +v.toFixed(5))).toEqual([2, 0, -1]);
    undoEditorScene(store);
    expect(store.doc.scene.entities.find((e) => e.id === 'c')!.transform.t).toEqual([0.5, 0, 0]);
  });

  it('Escape (cancel) restores and records nothing; a click without moving records nothing', () => {
    const { store } = setup();
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'p', 'world')!;
    const undo0 = store.doc.undo.length;
    const m = beginGizmoMove(store, t, 'xz', down(1, 0), worlds)!;
    m.update(down(3, 2), { step: 0.25, space: 'world' });
    expect(store.doc.scene.entities[0]!.transform.t).toEqual([3, 0, 2]);
    m.cancel();
    expect(store.doc.scene.entities[0]!.transform.t).toEqual([1, 0, 0]);
    expect(store.doc.undo.length).toBe(undo0);
    const still = beginGizmoMove(store, t, 'x', down(1, 0), worlds)!;
    still.update(down(1, 0), null);
    still.end();
    expect(store.doc.undo.length).toBe(undo0);
    expect(store.doc.open).toBeFalsy();
  });

  it('a ray that misses the axis line (parallel) does not start a move', () => {
    const { store } = setup();
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'p', 'world')!;
    expect(beginGizmoMove(store, t, 'y', down(1, 0), worlds)).toBeNull();
    expect(store.doc.open).toBeFalsy();
  });

  it('a root moved along x keeps y / z bit-exact (float64 translation, not the float32 matrix)', () => {
    const e: Entity = {
      ...cubeEntity('r', 'Root', null),
      transform: { t: [0.1, 2.0449162800700025, 1.364475283693962], r: rot(), s: [1, 1, 1] },
    };
    const store = createEditorScene('main', scene(e));
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'r', 'world')!;
    const m = beginGizmoMove(
      store,
      t,
      'x',
      { o: [0.1, 10, 1.364475283693962], d: [0, -1, 0] },
      worlds,
    )!;
    m.update({ o: [0.6, 10, 1.364475283693962], d: [0, -1, 0] }, null);
    m.end();
    const p = store.doc.scene.entities[0]!.transform.t;
    expect(p[0]).toBeCloseTo(0.6, 12);
    expect(p[1]).toBe(2.0449162800700025);
    expect(p[2]).toBe(1.364475283693962);
  });

  // SV02g: a hand-made screen layout (x handle to the right, 96 px; y up; z hidden end-on)
  const scaleL: ScaleLayout = {
    origin: { x: 100, y: 100 },
    worldLength: 1,
    basis: WORLD_BASIS,
    axes: [
      { handle: 'sx', dir: [1, 0, 0], end: { x: 196, y: 100 }, visible: true },
      { handle: 'sy', dir: [0, 1, 0], end: { x: 100, y: 4 }, visible: true },
      { handle: 'sz', dir: [0, 0, 1], end: { x: 100, y: 100 }, visible: false },
    ],
  };

  it('SV02g scale: an axis drag writes transform.s of that axis only (one undo step); position / rotation kept', () => {
    const { store } = setup();
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'p', 'local')!;
    const undo0 = store.doc.undo.length;
    const m = beginGizmoScale(store, t, scaleL, 'sx', { x: 172, y: 100 })!;
    m.update(down(0, 0), null, { x: 200, y: 100 });
    m.update(down(0, 0), null, { x: 220, y: 100 }); // +48 px = +0.5
    m.end();
    expect(store.doc.undo.length).toBe(undo0 + 1);
    const p = store.doc.scene.entities[0]!.transform;
    expect(p.s).toEqual([3, 2, 2]);
    expect(p.t).toEqual([1, 0, 0]);
    expect(p.r).toEqual(rotQuat(0, q, 0, q));
    undoEditorScene(store);
    expect(store.doc.scene.entities[0]!.transform.s).toEqual([2, 2, 2]);
  });

  it('SV02g scale: uniform from the centre, the minimum scale, Escape restores, no move = no step', () => {
    const { store } = setup();
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'c', 'local')!;
    const undo0 = store.doc.undo.length;
    const m = beginGizmoScale(store, t, scaleL, 'su', { x: 100, y: 100 })!;
    m.update(down(0, 0), null, { x: 100 - 500, y: 100 + 500 }); // far left / down
    const c = () => store.doc.scene.entities.find((e) => e.id === 'c')!.transform.s;
    expect(c()).toEqual([SCALE.min, SCALE.min, SCALE.min]);
    m.cancel();
    expect(c()).toEqual([1, 1, 1]);
    expect(store.doc.undo.length).toBe(undo0);
    const still = beginGizmoScale(store, t, scaleL, 'su', { x: 100, y: 100 })!;
    still.update(down(0, 0), null, { x: 100, y: 100 });
    still.end();
    expect(store.doc.undo.length).toBe(undo0);
    expect(store.doc.open).toBeFalsy();
    // a hidden (end-on) axis does not start a drag
    expect(beginGizmoScale(store, t, scaleL, 'sz', { x: 100, y: 100 })).toBeNull();
    expect(store.doc.open).toBeFalsy();
  });

  it('SV02i free rotate: one undo step, rotation about the origin, Escape restores, no move = no step', () => {
    const { store } = setup();
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'p', 'world')!;
    const sphere: FreeSphere = {
      center: t.position,
      radius: 1,
      origin: { x: 0, y: 0 },
      outline: [],
      world: [],
    };
    const undo0 = store.doc.undo.length;
    const m = beginGizmoFreeRotate(store, t, sphere, down(1, 0), worlds)!;
    expect(m.handle).toBe('rf');
    m.update(down(1.25, 0), null);
    m.update(down(1.5, 0), null); // the top point (0, 1, 0) goes to (0.5, sqrt(0.75), 0): 30 deg about -z
    m.end();
    expect(store.doc.undo.length).toBe(undo0 + 1);
    const p = store.doc.scene.entities[0]!.transform;
    const want = quatMul(quatAxisAngle([0, 0, -1], Math.PI / 6), [0, q, 0, q]);
    // the same rotation (q and -q are one; the stored form is Euler degrees, V605)
    const got = quatOf(p);
    const sign = Math.sign(
      got[0] * want[0]! + got[1] * want[1]! + got[2] * want[2]! + got[3] * want[3]!,
    );
    got.forEach((v, i) => expect(v * sign).toBeCloseTo(want[i]!, 6));
    expect(p.t).toEqual([1, 0, 0]);
    expect(p.s).toEqual([2, 2, 2]);
    undoEditorScene(store);
    expect(store.doc.scene.entities[0]!.transform.r).toEqual(rotQuat(0, q, 0, q));
    const c = beginGizmoFreeRotate(store, t, sphere, down(1, 0), worlds)!;
    c.update(down(1.4, 0.2), null);
    c.cancel();
    expect(store.doc.scene.entities[0]!.transform.r).toEqual(rotQuat(0, q, 0, q));
    const still = beginGizmoFreeRotate(store, t, sphere, down(1, 0), worlds)!;
    still.update(down(1, 0), null);
    still.end();
    expect(store.doc.undo.length).toBe(undo0);
    expect(store.doc.open).toBeFalsy();
  });
});

describe('rotate writes the nearest triple (V606, decision 0024 B Writers)', () => {
  const r6 = (a: readonly number[]) => a.map((v) => +v.toFixed(4) + 0);
  const DEG = Math.PI / 180;
  // a ring seen face-on is dragged in its plane (rotate-math: plane mode), which does not read
  // the view camera
  const noCamera = {} as ViewCamera;
  const ring = (handle: 'rx' | 'ry', axis: V3): RingLayout => ({
    handle,
    axis,
    points: [],
    front: [],
    world: [],
  });
  const store1 = (r: [number, number, number]) =>
    createEditorScene(
      'main',
      scene({ ...cubeEntity('a', 'A', null), transform: { t: [0, 0, 0], r, s: [1, 1, 1] } }),
    );
  const rOf = (s: ReturnType<typeof store1>) => s.doc.scene.entities[0]!.transform.r;

  it('a Y ring drag through 180 continues to 190 (not -170); undo restores the stored degrees', () => {
    const store = store1([0, 170, 0]);
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'a', 'world')!;
    // looking down -y; the point (cos a, 0, -sin a) of the ring plane is a turn of +a about +y
    const at = (a: number): Ray => ({ o: [Math.cos(a), 10, -Math.sin(a)], d: [0, -1, 0] });
    const p0 = { x: 0, y: 0 };
    const m = beginGizmoRotate(store, t, ring('ry', [0, 1, 0]), noCamera, at(0), p0, worlds)!;
    for (let d = 2; d <= 20; d += 2) m.update(at(d * DEG), null, p0);
    m.end();
    expect(r6(rOf(store))).toEqual([0, 190, 0]);
    undoEditorScene(store);
    expect(rOf(store)).toEqual([0, 170, 0]);
  });

  it('a snapped drag through 180 lands on the 15 deg step past it; Escape restores the stored triple', () => {
    const store = store1([0, 170, 0]);
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'a', 'world')!;
    const at = (a: number): Ray => ({ o: [Math.cos(a), 10, -Math.sin(a)], d: [0, -1, 0] });
    const p0 = { x: 0, y: 0 };
    const snap = { step: 0.25, space: 'world' as const };
    const m = beginGizmoRotate(store, t, ring('ry', [0, 1, 0]), noCamera, at(0), p0, worlds)!;
    for (let d = 2; d <= 28; d += 2) m.update(at(d * DEG), snap, p0);
    expect(r6(rOf(store))).toEqual([0, 200, 0]); // 28 deg snaps to 30: 170 + 30
    m.cancel();
    expect(rOf(store)).toEqual([0, 170, 0]);
    expect(store.doc.open).toBeFalsy();
  });

  it('an X ring drag through pitch 90 keeps z (no jump at the lock); written past 90', () => {
    const store = store1([80, 0, 20]);
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'a', 'world')!;
    // looking down -x; the point (0, -sin a, cos a) is a turn of +a about +x
    const at = (a: number): Ray => ({ o: [10, -Math.sin(a), Math.cos(a)], d: [-1, 0, 0] });
    const p0 = { x: 0, y: 0 };
    const m = beginGizmoRotate(store, t, ring('rx', [1, 0, 0]), noCamera, at(0), p0, worlds)!;
    const zs: number[] = [];
    for (let d = 1; d <= 20; d += 1) {
      m.update(at(d * DEG), null, p0);
      zs.push(rOf(store)[2]);
    }
    m.end();
    for (const z of zs) expect(z).toBeCloseTo(20, 4);
    expect(r6(rOf(store))).toEqual([100, 0, 20]);
    undoEditorScene(store);
    expect(rOf(store)).toEqual([80, 0, 20]);
  });

  it('V6R01: a refused write (past |v| <= 1e6) does not move the near value', () => {
    const store = store1([0, 999_990, 0]);
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'a', 'world')!;
    const at = (a: number): Ray => ({ o: [Math.cos(a), 10, -Math.sin(a)], d: [0, -1, 0] });
    const p0 = { x: 0, y: 0 };
    const m = beginGizmoRotate(store, t, ring('ry', [0, 1, 0]), noCamera, at(0), p0, worlds)!;
    m.update(at(170 * DEG), null, p0); // 1000160: refused
    expect(rOf(store)[1]).toBe(999_990);
    // 340 in all = -20: the nearest to the last WRITTEN value (999990) is 999970, accepted
    m.update(at(340 * DEG), null, p0);
    expect(rOf(store)[1]).toBeCloseTo(999_970, 3);
    m.cancel();
  });

  it('a free rotate starts from the stored multi-turn value (720 stays near 720)', () => {
    const store = store1([0, 720, 0]);
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'a', 'world')!;
    const sphere: FreeSphere = {
      center: t.position,
      radius: 1,
      origin: { x: 0, y: 0 },
      outline: [],
      world: [],
    };
    const m = beginGizmoFreeRotate(store, t, sphere, down(0, 0.0001), worlds)!;
    m.update(down(0.1, 0.0001), null);
    m.end();
    const r = rOf(store);
    expect(Math.abs(r[1] - 720)).toBeLessThan(10);
    undoEditorScene(store);
    expect(rOf(store)).toEqual([0, 720, 0]);
  });
});
