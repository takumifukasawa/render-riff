// G1d: the stage-3 lanes follow the scene's particles entities (one lane, pool and ParamSet each).
import { describe, expect, it, vi } from 'vitest';
import { defaultScene, type Scene } from '@render-riff/scene';
import {
  BUILTIN_EFFECTS,
  FREE_PARTICLES_VFX,
  laneIdsVfxLayer,
  paramsVfxLayer,
  rebuildLaneVfxLayer,
  rebuildStateVfxLayer,
  type EffectDef,
} from '@render-riff/vfx';
import { createParamRegistry, getParam, registerParamSet, setParamAny } from '@render-riff/params';
import { createAppVfxLayer } from './vfx-layer';
import {
  createSceneLanes,
  laneInstancesFor,
  midiTargetsForLanes,
  restartLaneParams,
  runnableVfxInstances,
  sceneVfxInstances,
  staleThrottleIds,
  syncSceneLanes,
  warnDroppedOverrides,
  writeLaneHosts,
} from './scene-lanes';
import { freeLaneRun } from '../../host/free-particles-source';
import type { SceneSystemsSource } from '../scene/scene-systems';

const particles = (id: string, lane: string, over: object = {}) => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components: [{ id: 'c-particles', type: 'particles', data: { lane, enabled: true, ...over } }],
});
const src = (entities: unknown[], revision: number): SceneSystemsSource => ({
  scene: { version: 8, entities } as unknown as Scene,
  runtime: { version: 8, entities: [] } as unknown as Scene,
  revision,
  source: 'editor',
});
const defFor = (e: string) => BUILTIN_EFFECTS.get(e) ?? null;

describe('scene lanes (G1d)', () => {
  it('no scene yet = the lanes the app always ran; the default scene holds the same effects', () => {
    expect(sceneVfxInstances(null).map((i) => i.id)).toEqual([
      'pointcloud',
      'voxels',
      'trails',
      'pointcloudAvoid',
      'free-particles',
    ]);
    const s = defaultScene();
    const d = sceneVfxInstances({ scene: s, runtime: s, revision: 0, source: 'editor' });
    expect(d.map((i) => i.effect).sort()).toEqual(
      sceneVfxInstances(null)
        .map((i) => i.effect)
        .sort(),
    );
  });

  it('two entities on one effect file: two lanes with their own param values; sync adds / removes', () => {
    const want = sceneVfxInstances(src([particles('a', 'trails'), particles('b', 'trails')], 1));
    const layer = createAppVfxLayer({
      instances: laneInstancesFor(want, defFor).instances,
    });
    const reg = createParamRegistry();
    const missing = vi.fn();
    const lanes = createSceneLanes(
      layer,
      { defFor, register: (set) => registerParamSet(reg, set), missing },
      (id) => paramsVfxLayer(layer, id),
    );
    expect([...reg.sets.keys()]).toEqual(['vfx.a', 'vfx.b']);
    setParamAny(paramsVfxLayer(layer, 'a'), 'throttle', 0.5);
    expect(getParam(paramsVfxLayer(layer, 'b'), 'throttle')).toBe(0);

    // b leaves, c (a user effect not read yet) and d arrive, a stays with its value
    const r = syncSceneLanes(
      lanes,
      layer,
      sceneVfxInstances(
        src([particles('a', 'trails'), particles('c', 'myEffect'), particles('d', 'voxels')], 2),
      ),
    );
    expect(r).toEqual({ added: ['d'], removed: ['b'] });
    expect(laneIdsVfxLayer(layer)).toEqual(['a', 'd']);
    expect([...reg.sets.keys()]).toEqual(['vfx.a', 'vfx.d']);
    expect(getParam(paramsVfxLayer(layer, 'a'), 'throttle')).toBe(0.5);
    expect(missing).toHaveBeenCalledWith('myEffect');
    // an entity that switches effect gets a new lane
    const r2 = syncSceneLanes(lanes, layer, sceneVfxInstances(src([particles('a', 'voxels')], 3)));
    expect(r2).toEqual({ added: ['a'], removed: ['a', 'd'] });
    expect(paramsVfxLayer(layer, 'a').schema.get('throttle')).toBeDefined();
  });

  it('a switched-off particles component runs no lane', () => {
    const off = particles('b', 'voxels');
    (off.components[0]!.data as { enabled: boolean }).enabled = false;
    const want = sceneVfxInstances(src([particles('a', 'trails'), off], 1));
    expect(want.map((i) => i.id)).toEqual(['a', 'b']);
    expect(runnableVfxInstances(want).map((i) => i.id)).toEqual(['a']);
  });

  it('MIDI targets follow the lane entities; the ones that cannot are kept and warned', () => {
    const targets = [
      'vfx.pointcloud.throttle',
      'background.frontFill',
      null,
      'vfx.trails.throttle',
    ];
    // migrated scene: the lane entities kept the old ids -> nothing changes
    expect(midiTargetsForLanes(targets, sceneVfxInstances(null))).toEqual({
      targets,
      warnings: [],
    });
    // pointcloud's id was taken (pointcloud-2 runs it); no entity runs trails
    const r = midiTargetsForLanes(targets, [
      { id: 'pointcloud-2', effect: 'pointcloud', enabled: true },
    ]);
    expect(r.targets).toEqual([
      'vfx.pointcloud-2.throttle',
      'background.frontFill',
      null,
      'vfx.trails.throttle',
    ]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^MIDI slot 4: vfx\.trails\.throttle: no entity runs/);
  });
});

describe('per-entity overrides (VI1c)', () => {
  const trails = BUILTIN_EFFECTS.get('trails')!;
  const start = (first: object[], deps: Partial<Parameters<typeof createSceneLanes>[1]> = {}) => {
    const wantOf = (es: object[]) => runnableVfxInstances(sceneVfxInstances(src(es, 1)));
    const layer = createAppVfxLayer({
      instances: laneInstancesFor(wantOf(first), defFor).instances,
    });
    const warn = vi.fn();
    const lanes = createSceneLanes(
      layer,
      { defFor, register: () => () => {}, log: { warn }, ...deps },
      (id) => paramsVfxLayer(layer, id),
    );
    const sync = (es: object[]) => syncSceneLanes(lanes, layer, wantOf(es));
    const get = (id: string, param: string) => getParam(paramsVfxLayer(layer, id), param);
    const revision = (id: string) => rebuildStateVfxLayer(layer, id).revision;
    return { layer, lanes, warn, sync, get, revision };
  };
  const life = (max: number, throttle?: number) => ({
    params: { life: { max } },
    ...(throttle === undefined ? {} : { throttle }),
  });
  const fileMax = (trails.initialize.find((n) => n.id === 'life')!.params as { max: number }).max;

  it('lanes start with their entity values; an edit reaches the running lane without a rebuild', () => {
    const s = start([particles('a', 'trails', life(0.5, 0.75)), particles('b', 'trails')]);
    expect([s.get('a', 'life.max'), s.get('a', 'throttle')]).toEqual([0.5, 0.75]);
    expect([s.get('b', 'life.max'), s.get('b', 'throttle')]).toEqual([fileMax, 0]);
    const set = paramsVfxLayer(s.layer, 'a');
    expect(s.sync([particles('a', 'trails', life(0.6, 0.75)), particles('b', 'trails')])).toEqual({
      added: [],
      removed: [],
    });
    expect(s.get('a', 'life.max')).toBe(0.6);
    expect(paramsVfxLayer(s.layer, 'a')).toBe(set);
    expect(s.revision('a')).toBeNull();
    // added later: the same
    s.sync([particles('a', 'trails', life(0.6, 0.75)), particles('c', 'trails', life(0.4, 1))]);
    expect([s.get('c', 'life.max'), s.get('c', 'throttle')]).toEqual([0.4, 1]);
  });

  it('a live value survives a scene change that leaves the overrides equal by value', () => {
    const s = start([particles('a', 'trails', life(0.5, 0.75))]);
    const set = paramsVfxLayer(s.layer, 'a');
    setParamAny(set, 'life.max', 0.9);
    setParamAny(set, 'throttle', 0.1);
    s.sync([particles('a', 'trails', life(0.5, 0.75)), particles('b', 'voxels')]);
    expect([s.get('a', 'life.max'), s.get('a', 'throttle')]).toEqual([0.9, 0.1]);
    // only the changed override resets its live value
    s.sync([particles('a', 'trails', life(0.5, 0.5))]);
    expect([s.get('a', 'life.max'), s.get('a', 'throttle')]).toEqual([0.9, 0.5]);
  });

  it('undo / redo of an override, and off / on, end with the authored values', () => {
    const s = start([particles('a', 'trails')]);
    setParamAny(paramsVfxLayer(s.layer, 'a'), 'life.max', 0.9);
    s.sync([particles('a', 'trails', life(0.5, 1))]);
    expect(s.get('a', 'life.max')).toBe(0.5);
    s.sync([particles('a', 'trails')]);
    expect([s.get('a', 'life.max'), s.get('a', 'throttle')]).toEqual([fileMax, 0]);
    s.sync([particles('a', 'trails', life(0.5, 1))]);
    expect([s.get('a', 'life.max'), s.get('a', 'throttle')]).toEqual([0.5, 1]);
    setParamAny(paramsVfxLayer(s.layer, 'a'), 'life.max', 0.9);
    s.sync([particles('a', 'trails', { ...life(0.5, 1), enabled: false })]);
    expect(laneIdsVfxLayer(s.layer)).toEqual([]);
    s.sync([particles('a', 'trails', life(0.5, 1))]);
    expect([s.get('a', 'life.max'), s.get('a', 'throttle')]).toEqual([0.5, 1]);
  });

  it('Restart puts the lanes back to the defaults of now, the overrides included', () => {
    const s = start([particles('a', 'trails', life(0.5, 1)), particles('b', 'trails')]);
    s.sync([particles('a', 'trails', life(0.6, 0.8)), particles('b', 'trails')]);
    const b = paramsVfxLayer(s.layer, 'b');
    for (const id of ['a', 'b']) {
      setParamAny(paramsVfxLayer(s.layer, id), 'life.max', 0.9);
      setParamAny(paramsVfxLayer(s.layer, id), 'throttle', 0.2);
    }
    restartLaneParams(s.layer, new Map([[b, 1]])); // b: started by a dev flag
    expect([s.get('a', 'life.max'), s.get('a', 'throttle')]).toEqual([0.6, 0.8]);
    expect([s.get('b', 'life.max'), s.get('b', 'throttle')]).toEqual([fileMax, 1]);
  });

  it('an override the effect does not take is warned once, and again after it was fixed', () => {
    const bad = { params: { nope: { x: 1 }, life: { max: 0.5 } } };
    const s = start([particles('a', 'trails', bad), particles('b', 'trails', bad)]);
    const frame = () => warnDroppedOverrides(s.lanes, s.layer);
    frame();
    frame();
    expect(s.warn).toHaveBeenCalledTimes(2);
    expect(s.warn.mock.calls[0]![0]).toMatch(
      /entity a \(effect trails\).*nope\.x = 1.*no module "nope"/,
    );
    expect(s.get('a', 'life.max')).toBe(0.5);
    // another edit, the same bad one still there
    s.sync([
      particles('a', 'trails', { params: { ...bad.params, life: { max: 0.6 } } }),
      particles('b', 'trails', bad),
    ]);
    frame();
    expect(s.warn).toHaveBeenCalledTimes(2);
    s.sync([particles('a', 'trails', life(0.6)), particles('b', 'trails', bad)]);
    frame();
    s.sync([particles('a', 'trails', bad), particles('b', 'trails', bad)]);
    frame();
    frame();
    expect(s.warn).toHaveBeenCalledTimes(3);
  });

  it('a removed lane leaves nothing behind; added again it is warned about as a new one (RA1)', () => {
    const bad = { params: { nope: { x: 1 } } };
    const s = start([particles('a', 'trails', bad), particles('b', 'trails')]);
    warnDroppedOverrides(s.lanes, s.layer);
    s.sync([particles('b', 'trails')]);
    expect([...s.lanes.dropped.keys()]).toEqual(['b']);
    s.sync([particles('a', 'trails', bad), particles('b', 'trails')]);
    warnDroppedOverrides(s.lanes, s.layer);
    expect(s.warn).toHaveBeenCalledTimes(2);
  });

  it('no warning while the effect file is not built yet; a rebuild that drops one is warned', async () => {
    let settled = false;
    const s = start([particles('a', 'trails', { params: { extra: { coefficient: 0.1 } } })], {
      settled: () => settled,
    });
    const drag = trails.update.find((n) => n.id === 'drag')!;
    const withExtra: EffectDef = {
      ...trails,
      update: [{ ...drag, id: 'extra' }, ...trails.update],
    };
    warnDroppedOverrides(s.lanes, s.layer);
    expect((await rebuildLaneVfxLayer(s.layer, 'a', withExtra)).status).toBe('applied');
    settled = true;
    warnDroppedOverrides(s.lanes, s.layer);
    expect(s.warn).not.toHaveBeenCalled();
    expect(s.get('a', 'extra.coefficient')).toBe(0.1);
    await rebuildLaneVfxLayer(s.layer, 'a', trails); // the module is removed from the file
    warnDroppedOverrides(s.lanes, s.layer);
    expect(s.warn).toHaveBeenCalledTimes(1);
  });

  it('the view opens again: a Throttle kept from before is dropped when the authored one moved', () => {
    const of = (...es: object[]) => sceneVfxInstances(src(es, 1));
    const before = of(
      particles('same', 'trails', { throttle: 0.5 }),
      particles('edited', 'trails'),
      particles('off', 'trails', { enabled: false }),
      particles('effect', 'trails'),
    );
    const now = of(
      particles('same', 'trails', { throttle: 0.5 }),
      particles('edited', 'trails', { throttle: 1 }),
      particles('off', 'trails'),
      particles('effect', 'voxels'),
      particles('new', 'trails'),
    );
    expect(staleThrottleIds(before, now)).toEqual(
      ['edited', 'off', 'effect', 'new'].map((id) => `vfx.${id}.throttle`),
    );
  });
});

describe('FU2: host values of the lanes', () => {
  it('every lane of the free-particles module gets them, a copy of the effect too', () => {
    const { def, modules } = freeLaneRun();
    const layer = createAppVfxLayer({
      instances: [
        { id: 'f1', def, modules },
        { id: 'c1', def: { ...FREE_PARTICLES_VFX, id: 'copy', name: 'copy' }, modules },
        { id: 't1', def: BUILTIN_EFFECTS.get('trails')! },
      ],
    });
    const value = (id: string, name: string) => {
      const e = layer.lanes.find((l) => l.ctl.id === id)!.ctl.effect;
      return e.paramValues[e.update.find((m) => m.id === 'acceleration')!.slots[name]!];
    };
    const trails = [...layer.lanes[2]!.ctl.effect.paramValues];
    const values = { width: 0, height: 0, midi: new Float32Array(16), audio: new Float32Array(8) };
    writeLaneHosts(layer, values);
    // the caller's object is reused every frame
    Object.assign(values, { width: 640, height: 360 });
    values.midi[5] = 0.5;
    values.audio[7] = 0.25;
    writeLaneHosts(layer, values);
    for (const id of ['f1', 'c1'])
      expect(
        ['hostResolution_x', 'hostResolution_y', 'hostMidi1_y', 'hostMidi0_x', 'hostAudio1_w'].map(
          (n) => value(id, n),
        ),
      ).toEqual([640, 360, 0.5, 0, 0.25]);
    expect([...layer.lanes[2]!.ctl.effect.paramValues]).toEqual(trails);
  });
});
