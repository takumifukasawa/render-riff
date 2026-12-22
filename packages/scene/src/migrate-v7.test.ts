/**
 * V605 (decision 0024 B / C): the v6 -> v7 migration (`transform.r` quaternion -> principal YXZ
 * degrees, tidy-rounded), the round trip of every older version to the same v7 scene, and what
 * the validation says about a quaternion in a v7 scene.
 */
import { describe, expect, it } from 'vitest';
import {
  asV5Entity,
  asV6Entity,
  beforeVfxLanes,
  DEFAULT_SCENE_V1,
  legacyDefaultScene,
} from './fixtures-v1';
import {
  applySceneOps,
  createCoreRegistry,
  defaultScene,
  eulerDegToQuat,
  findPreset,
  migrateScene,
  migrateSceneV6,
  parseSceneFile,
  presetEntity,
  quatFromZ,
  readScene,
  rotationFromZ,
  serializeSceneFile,
  validateScene,
  type Entity,
  type Scene,
} from './index';

const v6Entity = (id: string, r: unknown) => ({
  id,
  name: id,
  parent: null,
  transform: { t: [1, 2, 3], r, s: [1, 1, 1] },
  components: [],
});
const migratedR = (r: unknown): unknown => {
  const m = migrateScene({ version: 6, entities: [v6Entity('a', r)] });
  if (!m.ok) throw new Error(m.problem);
  return (m.scene as { entities: Entity[] }).entities[0]!.transform.r;
};

describe('migration v6 -> v7 (V605)', () => {
  it('the quaternion becomes principal YXZ degrees, tidy-rounded', () => {
    const h = Math.SQRT1_2;
    expect(migratedR([0, 0, 0, 1])).toEqual([0, 0, 0]);
    expect(migratedR([0, h, 0, h])).toEqual([0, 90, 0]); // +90 about Y, not 89.99999999999999
    expect(migratedR([0, 0, 0, -1])).toEqual([0, 0, 0]); // -q is the same rotation
    expect(migratedR(eulerDegToQuat([30, -40, 120]))).toEqual([30, -40, 120]);
    // a rotation written past 180 comes back principal
    expect(migratedR(eulerDegToQuat([0, 200, 0]))).toEqual([0, -160, 0]);
    // the singularity: z = 0, the roll folded into y
    expect(migratedR(eulerDegToQuat([90, 30, 20]))).toEqual([90, 10, 0]);
    // v6 accepted any 4 finite numbers: an unnormalized one reads as its rotation
    expect(migratedR([0, 2, 0, 2])).toEqual([0, 90, 0]);
  });
  it('the default Spot preset (straight down) migrates to its v7 value', () => {
    const r = createCoreRegistry();
    const spot = presetEntity(r, findPreset(r, 'spot-light')!, 's', 'Spot', null);
    expect(spot.transform.r).toEqual([-90, 0, 0]); // pitch -90: local -Z points down
    expect(migratedR(quatFromZ([0, 1, 0]))).toEqual(spot.transform.r);
  });
  it('the default Sun migrates to the degrees the defaults write', () => {
    const sun = defaultScene().entities.find((e) => e.id === 'sun')!;
    expect(migratedR(quatFromZ([0.4, 0.8, 0.3]))).toEqual(sun.transform.r);
    expect(rotationFromZ([0.4, 0.8, 0.3])).toEqual(sun.transform.r);
  });
  it('is pure and leaves an r it cannot read alone (validation reports it)', () => {
    const raw = { version: 6, entities: [v6Entity('a', [0, 0, 0, 1]), v6Entity('b', 'x'), 7] };
    const before = JSON.stringify(raw);
    const out = migrateSceneV6(raw);
    expect(JSON.stringify(raw)).toBe(before);
    expect(out['version']).toBe(7);
    const [a, b, c] = out['entities'] as unknown[];
    expect((a as Entity).transform.r).toEqual([0, 0, 0]);
    expect(b).toEqual(v6Entity('b', 'x'));
    expect(c).toBe(7);
    const r = readScene(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(/entity b: transform\.r: rotation must be 3 finite/);
  });
});

describe('round trip: v1..v6 to the same v7 scene (V605, decision 0024 C)', () => {
  it('the legacy default scene written in each older version reads to the same v7 scene', () => {
    const want = legacyDefaultScene();
    const old = beforeVfxLanes(want.entities);
    const asV6 = old.map(asV6Entity);
    const asV5 = old.map(asV5Entity);
    const v4Entities: Record<string, unknown>[] = asV5.map((e) => ({
      ...e,
      components: Object.fromEntries(
        (e['components'] as { type: string; data: unknown }[]).map((c) => [c.type, c.data]),
      ),
    }));
    for (const [version, scene] of [
      [1, DEFAULT_SCENE_V1],
      [2, { version: 2, entities: v4Entities.slice(0, 4) }],
      [3, { version: 3, entities: v4Entities.filter((e) => e['id'] !== 'post-process') }],
      [4, { version: 4, entities: v4Entities }],
      [5, { version: 5, entities: asV5 }],
      [6, { version: 6, entities: asV6 }],
      [7, { version: 7, entities: old }], // G1d: v7 -> v8 appends the VFX lane entities
    ] as const) {
      const r = readScene(scene);
      expect(r, `v${version}`).toEqual({ ok: true, scene: want, migratedFrom: version });
    }
    // and a saved v7 file reads back unchanged
    expect(parseSceneFile(serializeSceneFile(want))).toEqual({ ok: true, scene: want });
  });
});

describe('a quaternion in a v7 scene (V605)', () => {
  const scene = (r: unknown): Scene =>
    ({ version: 8, entities: [v6Entity('a', r)] }) as unknown as Scene;
  it('validation names the conversion; degrees are kept as given (no wrap)', () => {
    const q = validateScene(scene([0, 0, 0, 1]));
    expect(q.ok).toBe(false);
    if (!q.ok)
      expect(q.problem).toBe(
        'entity a: transform.r: rotation is Euler degrees (YXZ); convert a quaternion with fromQuat',
      );
    const big = validateScene(scene([0, 0, 1e6 + 1]));
    expect(big.ok).toBe(false);
    const multi = validateScene(scene([0, 720, -1e6]));
    expect(multi.ok).toBe(true);
    if (multi.ok) expect(multi.scene.entities[0]!.transform.r).toEqual([0, 720, -1e6]);
  });
  it('an op writing a quaternion is refused; whole degrees and one axis are accepted', () => {
    const s = scene([0, 0, 0]);
    expect(() =>
      applySceneOps(s, [{ op: 'set', id: 'a', path: ['transform', 'r'], value: [0, 0, 0, 1] }]),
    ).toThrow(expect.objectContaining({ name: 'SceneOpError' }));
    expect(() =>
      applySceneOps(s, [{ op: 'set', id: 'a', path: ['transform', 'r'], value: [0, 0, 0, 1] }]),
    ).toThrow(/convert a quaternion with fromQuat/);
    const done = applySceneOps(s, [
      { op: 'set', id: 'a', path: ['transform', 'r'], value: [10, 370, 0] },
    ]);
    expect(done.scene.entities[0]!.transform.r).toEqual([10, 370, 0]);
  });
});
