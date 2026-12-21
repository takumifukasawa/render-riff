// G1d: the stage-3 lanes follow the scene's particles entities (one lane, pool and ParamSet each).
import { describe, expect, it, vi } from 'vitest';
import { defaultScene, type Scene } from '@render-riff/scene';
import { BUILTIN_EFFECTS, laneIdsVfxLayer, paramsVfxLayer } from '@render-riff/vfx';
import { createParamRegistry, getParam, registerParamSet, setParamAny } from '@render-riff/params';
import { createAppVfxLayer } from './vfx-layer';
import {
  createSceneLanes,
  laneInstancesFor,
  midiTargetsForLanes,
  runnableVfxInstances,
  sceneVfxInstances,
  syncSceneLanes,
} from './scene-lanes';
import type { SceneSystemsSource } from '../scene/scene-systems';

const particles = (id: string, lane: string) => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components: [{ id: 'c-particles', type: 'particles', data: { lane, enabled: true } }],
});
const src = (entities: unknown[], revision: number): SceneSystemsSource => ({
  scene: { version: 8, entities } as unknown as Scene,
  runtime: { version: 8, entities: [] } as unknown as Scene,
  revision,
  source: 'editor',
});
const defFor = (e: string) => BUILTIN_EFFECTS.get(e) ?? null;

describe('scene lanes (G1d)', () => {
  it('no scene yet = the four lanes the app always ran; the default scene holds the same', () => {
    expect(sceneVfxInstances(null).map((i) => i.id)).toEqual([
      'pointcloud',
      'voxels',
      'trails',
      'pointcloudAvoid',
    ]);
    const s = defaultScene();
    const d = sceneVfxInstances({ scene: s, runtime: s, revision: 0, source: 'editor' });
    expect(d.map((i) => i.id)).toEqual(sceneVfxInstances(null).map((i) => i.id));
  });

  it('two entities on one effect file: two lanes with their own param values; sync adds / removes', () => {
    const want = sceneVfxInstances(src([particles('a', 'trails'), particles('b', 'trails')], 1));
    const layer = createAppVfxLayer({
      compile: null,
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
    expect(r.warnings[0]).toMatch(/^MIDI slot 3: vfx\.trails\.throttle: no entity runs/);
  });
});
