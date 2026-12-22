/**
 * G1d (decision 0043 #6): VFX lanes as scene entities. The v7 -> v8 migration (a current-format
 * scene of before G1d and a v1 scene), the lane list of a scene, and the binding id rewrite of a
 * project with old ids (bindings follow; the ones that cannot are warnings, never dropped).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SCENE_V1 } from './fixtures-v1';
import {
  defaultScene,
  LEGACY_VFX_LANES,
  migrateScene,
  readScene,
  rewriteVfxParamId,
  rewriteVfxParamIds,
  vfxInstancesOf,
  type Scene,
} from './index';

const particles = (id: string, lane: string, enabled?: boolean) => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components: [
    {
      id: 'c-particles',
      type: 'particles',
      data: enabled === undefined ? { lane } : { lane, enabled },
    },
  ],
});
const empty = (id: string) => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components: [],
});
const LANES = LEGACY_VFX_LANES.map((l) => l.lane);

describe('scene v7 -> v8 (G1d)', () => {
  it('a v7 scene gets one particles entity per old lane, ids = the lane ids, and validates', () => {
    const v7 = { version: 7, entities: [particles('sparks', 'trails', true)] };
    const r = readScene(v7);
    expect(r.ok && r.migratedFrom).toBe(7);
    if (!r.ok) return;
    expect(r.scene.version).toBe(8);
    expect(vfxInstancesOf(r.scene)).toEqual([
      { id: 'sparks', effect: 'trails', enabled: true },
      ...LANES.map((l) => ({ id: l, effect: l, enabled: true })),
    ]);
    expect(r.scene.entities.find((e) => e.id === 'pointcloudAvoid')!.name).toBe('PointCloud Avoid');
  });

  it('a taken id is made unique (and the bindings follow it, below)', () => {
    const m = migrateScene({ version: 7, entities: [empty('trails')] });
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    const s = m.scene as Scene;
    expect(vfxInstancesOf(s).map((i) => [i.id, i.effect])).toContainEqual(['trails-2', 'trails']);
  });

  it('a v1 scene migrates through every step to v8 with the lane entities', () => {
    const r = readScene(DEFAULT_SCENE_V1);
    expect(r.ok && r.migratedFrom).toBe(1);
    if (!r.ok) return;
    expect(r.scene.version).toBe(8);
    expect(vfxInstancesOf(r.scene).map((i) => i.id)).toEqual(LANES);
    // the v1 free particles stay the stage-1 particles, not a lane
    expect(vfxInstancesOf(r.scene).some((i) => i.effect === 'free-particles')).toBe(false);
  });

  it('a v8 scene is unchanged; the default scene holds the four lanes', () => {
    const s = defaultScene();
    expect(migrateScene(s)).toEqual({ ok: true, scene: s, from: 8 });
    expect(vfxInstancesOf(s).map((i) => i.effect)).toEqual(LANES);
  });
});

describe('binding id rewrite (G1d)', () => {
  const migrated = (entities: unknown[]): Scene => {
    const r = readScene({ version: 7, entities });
    if (!r.ok) throw new Error(r.problem);
    return r.scene;
  };

  it('an old project: ids follow their lane entity; nothing else changes', () => {
    const s = migrated([empty('trails'), particles('sparks', 'voxels')]);
    const old = [
      'vfx.pointcloud.throttle', // lane entity `pointcloud`: same id
      'vfx.trails.throttle', // id taken by an Empty: moved to `trails-2`
      'vfx.trails.drag1.drag',
      'vfx.free-particles.throttle', // stage-1 particles: not a lane
      'background.frontFill',
      null,
    ];
    const r = rewriteVfxParamIds(old, s);
    expect(r.ids).toEqual([
      'vfx.pointcloud.throttle',
      'vfx.trails-2.throttle',
      'vfx.trails-2.drag1.drag',
      'vfx.free-particles.throttle',
      'background.frontFill',
      null,
    ]);
    expect(r.warnings).toEqual([]);
    // voxels has two entities (the migrated lane and `sparks`): the one named after it wins
    expect(rewriteVfxParamId('vfx.voxels.throttle', s)).toEqual({
      ok: true,
      id: 'vfx.voxels.throttle',
      changed: false,
    });
    expect(rewriteVfxParamId('vfx.sparks.throttle', s)).toMatchObject({ ok: true, changed: false });
  });

  it('ids that cannot follow are kept and reported (deleted lane, ambiguous effect)', () => {
    const s = {
      version: 8,
      entities: [particles('a', 'voxels'), particles('b', 'voxels'), particles('c', 'trails')],
    };
    const r = rewriteVfxParamIds(
      ['vfx.pointcloud.throttle', 'vfx.voxels.throttle', 'vfx.trails.throttle'],
      s,
    );
    expect(r.ids).toEqual(['vfx.pointcloud.throttle', 'vfx.voxels.throttle', 'vfx.c.throttle']);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatch(
      /vfx\.pointcloud\.throttle: no entity runs a VFX lane "pointcloud"/,
    );
    expect(r.warnings[1]).toMatch(/2 entities run effect "voxels" \(a, b\)/);
  });
});
