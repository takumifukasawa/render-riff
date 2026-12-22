/**
 * G1d (decision 0043 #6): VFX lanes as scene entities. The v7 -> v8 migration (a current-format
 * scene of before G1d and a v1 scene), the lane list of a scene, and the binding id rewrite of a
 * project with old ids (bindings follow; the ones that cannot are warnings, never dropped).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SCENE_V1 } from './fixtures-v1';
import {
  createOverrides,
  defaultScene,
  firstFreeParticlesEntity,
  LEGACY_VFX_LANES,
  migrateScene,
  parseSceneFile,
  readScene,
  rewriteVfxParamId,
  rewriteVfxParamIds,
  serializeSceneFile,
  vfxInstancesOf,
  vfxOverrideWriteProblem,
  writeOverride,
  type OverridePath,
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

describe('per-entity param overrides (particles data.params / data.throttle)', () => {
  const sceneWith = (extra: Record<string, unknown>) => {
    const e = particles('sparks', 'trails', true);
    Object.assign(e.components[0]!.data, extra);
    return { version: 8, entities: [e] };
  };
  const read = (extra: Record<string, unknown>): Scene => {
    const r = readScene(sceneWith(extra));
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.scene;
  };
  const params = { color: { r: 1, on: true, mode: 'random' }, spawn: { seed: 3 } };

  it('both keys survive parse -> serialize -> parse, and reach the VfxInstance', () => {
    const scene = read({ params, throttle: 0.5 });
    const again = parseSceneFile(serializeSceneFile(scene));
    expect(again.ok && again.scene).toEqual(scene);
    expect(vfxInstancesOf(scene)).toEqual([
      { id: 'sparks', effect: 'trails', enabled: true, params, throttle: 0.5 },
    ]);
  });

  it('a scene without them is unchanged and its instance has neither key', () => {
    const scene = read({});
    expect(scene.entities[0]!.components[0]!.data).toEqual({ lane: 'trails', enabled: true });
    const text = serializeSceneFile(scene);
    expect(text).not.toMatch(/params|throttle/);
    expect(Object.keys(vfxInstancesOf(scene)[0]!)).toEqual(['id', 'effect', 'enabled']);
  });

  it.each([
    [{ params: 3 }, 'particles.params must be'],
    [{ params: { color: 1 } }, 'particles.params.color must be'],
    [{ params: { color: { r: [1] } } }, 'particles.params.color.r must be'],
    [{ params: { color: { r: null } } }, 'particles.params.color.r must be'],
    [{ params: { 'a.b': {} } }, 'particles.params: key "a.b"'],
    [{ params: { color: { 'r.x': 1 } } }, 'particles.params.color: key "r.x"'],
    [{ throttle: 1.5 }, 'particles.throttle must be'],
    [{ throttle: '1' }, 'particles.throttle must be'],
  ])('bad shape %j is a validation error naming the path', (extra, message) => {
    const r = readScene(sceneWith(extra));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r).replaceAll('\\"', '"')).toContain(message);
  });

  it('a script write is refused and names the live param', () => {
    const e = read({ params, throttle: 0.5 }).entities[0]!;
    const bare = read({}).entities[0]!;
    const o = createOverrides();
    const write = (keys: string[], v: unknown, entity = e) =>
      writeOverride(
        o,
        'x',
        entity,
        ['components', 'c-particles', 'data', ...keys] as unknown as OverridePath,
        v,
      );
    expect(() => write(['params', 'color', 'r'], 1)).toThrow('vfx.sparks.color.r');
    expect(() => write(['params', 'color', 'r'], 1, bare)).toThrow('vfx.sparks.color.r');
    expect(() => write(['params'], {})).toThrow('vfx.sparks.<module>.<param>');
    expect(() => write(['throttle'], 1)).toThrow('vfx.sparks.throttle');
    expect(o.patch).toEqual({});
    write(['enabled'], false); // the other keys stay writable
    expect(o.revision).toBe(1);
  });
});

describe('free-particles entities as lanes (FU1)', () => {
  const FREE = 'free-particles';
  const over = particles('f2', FREE, false);
  Object.assign(over.components[0]!.data, { throttle: 0.5, params: { out: { slowR: 1 } } });
  const scene = {
    entities: [particles('a', 'trails'), particles('f1', FREE), empty('e'), over],
  };

  it('vfxInstancesOf: excluded by default, in hierarchy order with the option', () => {
    const lane = { id: 'a', effect: 'trails', enabled: true };
    expect(vfxInstancesOf(scene)).toEqual([lane]);
    expect(vfxInstancesOf(scene, { freeParticles: false })).toEqual([lane]);
    expect(vfxInstancesOf(scene, { freeParticles: true })).toEqual([
      lane,
      { id: 'f1', effect: 'freeParticles', enabled: true },
      {
        id: 'f2',
        effect: 'freeParticles',
        enabled: false,
        params: { out: { slowR: 1 } },
        throttle: 0.5,
      },
    ]);
  });

  it('firstFreeParticlesEntity: scene layer, then runtime layer; a disabled one counts', () => {
    const none = { entities: [particles('a', 'trails'), empty('e')] };
    const runtime = { entities: [particles('r1', FREE), particles('r2', FREE)] };
    expect(firstFreeParticlesEntity(scene)).toBe('f1');
    expect(firstFreeParticlesEntity({ entities: [over, particles('f1', FREE)] })).toBe('f2');
    expect(firstFreeParticlesEntity(scene, runtime)).toBe('f1');
    expect(firstFreeParticlesEntity(none, runtime)).toBe('r1');
    expect(firstFreeParticlesEntity(none, none)).toBeNull();
    expect(firstFreeParticlesEntity(none)).toBeNull();
  });

  it('rewriteVfxParamId: vfx.<free entity>.* is a lane id only with the option', () => {
    const id = 'vfx.f2.out.slowR';
    const same = { ok: true, id, changed: false };
    expect(rewriteVfxParamId(id, scene)).toMatchObject({ ok: false });
    expect(rewriteVfxParamId(id, scene, { freeParticles: true })).toEqual(same);
    expect(rewriteVfxParamIds([id], scene).warnings).toHaveLength(1);
    expect(rewriteVfxParamIds([id], scene, { freeParticles: true })).toEqual({
      ids: [id],
      warnings: [],
    });
    // the option adds entity ids only: the effect id was never a param namespace
    expect(
      rewriteVfxParamId('vfx.freeParticles.throttle', scene, { freeParticles: true }),
    ).toMatchObject({ ok: false });
    expect(rewriteVfxParamId('vfx.trails.throttle', scene, { freeParticles: true })).toEqual({
      ok: true,
      id: 'vfx.a.throttle',
      changed: true,
    });
  });
});

describe('vfxOverrideWriteProblem: the live param it names (U9)', () => {
  const item = (lane: string) => ({ type: 'particles', data: { lane } });
  it('is the one of that entity, for free-particles entities too', () => {
    for (const lane of ['sparks', 'free-particles']) {
      expect(vfxOverrideWriteProblem('e2', item(lane), ['params', 'out', 'slowR'])).toContain(
        'drive the live param vfx.e2.out.slowR instead',
      );
      expect(vfxOverrideWriteProblem('e2', item(lane), ['throttle'])).toContain(
        'vfx.e2.throttle instead',
      );
      expect(vfxOverrideWriteProblem('e2', item(lane), ['params'])).toContain(
        'vfx.e2.<module>.<param> instead',
      );
    }
    expect(vfxOverrideWriteProblem('e2', item('free-particles'), ['lane'])).toBeNull();
  });
});
