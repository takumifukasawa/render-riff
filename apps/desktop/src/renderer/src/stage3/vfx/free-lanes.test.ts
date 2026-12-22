// FU3: the free-particles entities as stage-3 lanes: whose the old ids are, and where they are drawn.
import { describe, expect, it } from 'vitest';
import type { Scene, VfxInstance } from '@render-riff/scene';
import {
  addLaneVfxLayer,
  createFreeWorld,
  laneIdsVfxLayer,
  paramsVfxLayer,
  reanchorFreeWorld,
  type EffectDef,
  type FreeWorldPoses,
} from '@render-riff/vfx';
import {
  createParamRegistry,
  getParam,
  listParams,
  registerParamSet,
  resolveParam,
  setParamAliases,
  setParamAny,
} from '@render-riff/params';
import { freeLaneRun } from '../../host/free-particles-source';
import { effectDefForLane, effectModulesForLane } from './active-layer';
import {
  foldFreeParams,
  freeLaneAliases,
  freeLaneIds,
  freeLaneOwner,
  placeFreeLanes,
} from './free-lanes';
import {
  createSceneLanes,
  laneInstancesFor,
  runnableVfxInstances,
  sceneVfxInstances,
  staleThrottleIds,
  syncSceneLanes,
} from './scene-lanes';
import { createAppVfxLayer } from './vfx-layer';
import type { SceneSystemsSource } from '../scene/scene-systems';

const particles = (id: string, lane = 'free-particles', over: object = {}) => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components: [{ id: 'c-particles', type: 'particles', data: { lane, enabled: true, ...over } }],
});
const src = (entities: unknown[], runtime: unknown[] = []): SceneSystemsSource => ({
  scene: { version: 8, entities } as unknown as Scene,
  runtime: { version: 8, entities: runtime } as unknown as Scene,
  revision: 1,
  source: 'editor',
});
const of = (...es: object[]) => sceneVfxInstances(src(es));
const DEF = freeLaneRun().def;
const T = 'vfx.free-particles.throttle';

describe('freeLaneOwner', () => {
  it('the first free-particles entity, scene before runtime, switched off counts', () => {
    expect(freeLaneOwner(of(particles('a', 'trails'), particles('b'), particles('c')))).toBe('b');
    expect(freeLaneOwner(of(particles('b', undefined, { enabled: false }), particles('c')))).toBe(
      'b',
    );
    expect(freeLaneOwner(sceneVfxInstances(src([], [particles('r')])))).toBe('r');
    expect(freeLaneOwner(of(particles('a', 'trails')))).toBeNull();
    expect(freeLaneOwner(sceneVfxInstances(null))).toBe('free-particles');
  });

  it('an entity literally called free-particles has the ids as its own', () => {
    expect(freeLaneOwner(of(particles('a'), particles('free-particles')))).toBe('free-particles');
    expect(freeLaneOwner(of(particles('a'), particles('free-particles', 'trails')))).toBeNull();
  });
});

/** The registry and lanes of a scene, as the stage-3 view builds them. */
function view(entities: object[]) {
  const layer = createAppVfxLayer({
    instances: laneInstancesFor(
      runnableVfxInstances(of(...entities)),
      effectDefForLane,
      effectModulesForLane,
    ).instances,
  });
  const reg = createParamRegistry();
  const lanes = createSceneLanes(
    layer,
    {
      defFor: effectDefForLane,
      modulesFor: effectModulesForLane,
      register: (set) => registerParamSet(reg, set),
    },
    (id) => paramsVfxLayer(layer, id),
  );
  const world = createFreeWorld();
  registerParamSet(reg, world.params);
  const follow = (es: object[]) => {
    const instances: VfxInstance[] = of(...es);
    syncSceneLanes(lanes, layer, runnableVfxInstances(instances));
    setParamAliases(reg, freeLaneAliases(freeLaneOwner(instances), DEF));
  };
  follow(entities);
  return { layer, reg, world, follow, set: (id: string) => paramsVfxLayer(layer, id) };
}

describe('vfx.free-particles.* = the first entity', () => {
  it('throttle, pointSize and opacity are the entity params themselves, listed once', () => {
    const v = view([particles('a'), particles('b')]);
    for (const [old, now] of [
      ['throttle', 'throttle'],
      ['pointSize', 'out.pointSize'],
      ['opacity', 'out.opacity'],
    ]) {
      const hit = resolveParam(v.reg, `vfx.free-particles.${old}`)!;
      expect([hit.set, hit.param]).toEqual([v.set('a'), now]);
    }
    const ids = listParams(v.reg).map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id.startsWith('vfx.free-particles.'))).toEqual([
      'vfx.free-particles.world.anchor',
      'vfx.free-particles.world.x',
      'vfx.free-particles.world.y',
      'vfx.free-particles.world.z',
      'vfx.free-particles.world.scale',
    ]);
    // two entities, two values
    setParamAny(resolveParam(v.reg, T)!.set, 'throttle', 0.7);
    expect([getParam(v.set('a'), 'throttle'), getParam(v.set('b'), 'throttle')]).toEqual([0.7, 0]);
  });

  it('follows the first entity; none or a switched-off first resolves to nothing', () => {
    const v = view([particles('a'), particles('b')]);
    v.follow([particles('b'), particles('a')]);
    expect(resolveParam(v.reg, T)!.set).toBe(v.set('b'));
    v.follow([particles('b', undefined, { enabled: false }), particles('a')]);
    expect(laneIdsVfxLayer(v.layer)).toEqual(['a']);
    expect(resolveParam(v.reg, T)).toBeNull();
    v.follow([particles('t', 'trails')]);
    expect(resolveParam(v.reg, T)).toBeNull();
    expect(resolveParam(v.reg, 'vfx.free-particles.world.x')).not.toBeNull();
  });

  it('an entity with the id free-particles: one registration, all ids are its own', () => {
    const v = view([particles('a'), particles('free-particles')]);
    expect(resolveParam(v.reg, T)!.set).toBe(v.set('free-particles'));
    expect(resolveParam(v.reg, 'vfx.free-particles.opacity')).toMatchObject({
      set: v.set('free-particles'),
      param: 'out.opacity',
    });
  });

  it('a render module of another name is followed; without one the look ids lead nowhere', () => {
    const named = { ...DEF, render: [{ id: 'dots', module: 'OutputFreePoint' }] } as EffectDef;
    expect(freeLaneAliases('a', named).get('vfx.free-particles.pointSize')).toBe(
      'vfx.a.dots.pointSize',
    );
    const quads = { ...DEF, render: [{ id: 'out', module: 'OutputQuad' }] } as EffectDef;
    expect([...freeLaneAliases('a', quads).keys()]).toEqual([T]);
  });
});

describe('saved values (foldFreeParams)', () => {
  it('an old value moves to the entity; the entity value wins; no entity drops it', () => {
    const old = { [T]: 0.4, 'vfx.free-particles.pointSize': 5, 'vfx.free-particles.world.x': 1 };
    expect(foldFreeParams(old, 'a', DEF)).toEqual({
      'vfx.a.throttle': 0.4,
      'vfx.a.out.pointSize': 5,
      'vfx.free-particles.world.x': 1,
    });
    expect(foldFreeParams({ ...old, 'vfx.a.throttle': 0.9 }, 'a', DEF)['vfx.a.throttle']).toBe(0.9);
    expect(foldFreeParams(old, null, DEF)).toEqual({ 'vfx.free-particles.world.x': 1 });
    expect(foldFreeParams(old, 'free-particles', DEF)).toEqual({
      [T]: 0.4,
      'vfx.free-particles.out.pointSize': 5,
      'vfx.free-particles.world.x': 1,
    });
  });

  it('a Throttle saved in the scene since the view closed wins for a free entity too', () => {
    expect(
      staleThrottleIds(of(particles('a')), of(particles('a', undefined, { throttle: 0.7 }))),
    ).toEqual(['vfx.a.throttle']);
    expect(staleThrottleIds(sceneVfxInstances(null), of(particles('a')))).toEqual([
      'vfx.a.throttle',
    ]);
  });

  it('a lane starts at the scene Throttle and overrides', () => {
    const v = view([
      particles('a', undefined, { throttle: 0.7, params: { out: { opacity: 2 } } }),
      particles('b'),
    ]);
    expect(getParam(v.set('a'), 'throttle')).toBe(0.7);
    expect(resolveParam(v.reg, T)!.decl.default).toBe(0.7);
    expect(getParam(v.set('a'), 'out.opacity')).toBe(2);
    expect(getParam(v.set('b'), 'out.opacity')).toBe(0.25);
  });
});

describe('placeFreeLanes', () => {
  // looking along -Z from (0, 1.4, 0.3)
  const phone = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0.3, 1];
  const at = (m: Float32Array) => [...m.slice(12, 15)].map((x) => Math.round(x * 1e4) / 1e4);

  it('entity matrix x world params for every free lane, no other lane; also without a revision', () => {
    const layer = createAppVfxLayer({ instances: [] });
    addLaneVfxLayer(layer, { id: 'a', ...freeLaneRun() });
    addLaneVfxLayer(layer, { id: 'b', ...freeLaneRun() });
    addLaneVfxLayer(layer, { id: 't', def: effectDefForLane('trails')! });
    expect(freeLaneIds(layer)).toEqual(['a', 'b']);
    const model = (id: string) => layer.lanes.find((l) => l.ctl.id === id)!.model.model;
    const world = createFreeWorld();
    const b = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, 0, 0, 1];
    let poses: FreeWorldPoses = { phone: null, camera: null };
    const frame = (dt = 0.01) => placeFreeLanes(layer, world, new Map([['b', b]]), () => poses, dt);

    frame();
    expect(at(model('a'))).toEqual([0, 0, 0]);
    expect(model('a')[0]).toBeCloseTo(0.4);
    poses = { phone, camera: null };
    frame();
    expect(world.anchor).toBeNull(); // nothing is drawn yet: the anchor waits
    setParamAny(paramsVfxLayer(layer, 'b'), 'throttle', 1);
    frame();
    expect(at(model('a'))).toEqual([0, 1.4, -1.2]);
    expect(at(model('b'))).toEqual([10, 2.8, -2.4]);
    expect(model('b')[0]).toBeCloseTo(0.8);
    setParamAny(world.params, 'y', 0.6);
    frame();
    expect(at(model('a'))).toEqual([0, 2, -1.2]);
    reanchorFreeWorld(world);
    poses = { phone: null, camera: [...phone.slice(0, 12), 5, 0, 0, 1] };
    frame();
    expect(at(model('a'))).toEqual([5, 0.6, -1.5]);
    expect([...model('t')]).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  });
});
