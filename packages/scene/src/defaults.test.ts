import { describe, expect, it } from 'vitest';
import {
  applySceneOp,
  componentEnabled,
  findComponent,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  DEFAULT_SUN_FROM,
  rotationFromZ,
  worldMatrices,
  FREE_PARTICLES_LANE,
  validateScene,
  isSdfMapFile,
  IPHONE_SOURCE_ACTOR,
  IPHONE_CAMERA_ACTOR,
  type Entity,
  type Scene,
  type JsonObject,
  LEGACY_VFX_LANES,
} from './index';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  roleSpecOf,
  roleTypeOf,
  rot,
  testEntity,
  type RoleSpec,
} from './test-builders';

// V604: a role spec as the primary component, or a raw component item (malformed values)
const ent = (role: Record<string, unknown>): Entity =>
  'id' in role
    ? ({
        id: 'a',
        name: 'a',
        parent: null,
        transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
        components: [role],
      } as unknown as Entity)
    : testEntity({ id: 'a', role: role as RoleSpec });
const scene = (e: Entity): Scene => ({ version: 8, entities: [e] });
const item = (type: string, data: unknown) => ({ id: `c-${type}`, type, data });

describe('default scene (SC02, A401 actors)', () => {
  it('validates and holds the particles, grid, (T414) light, (C401) cameras and no iPhone (S401)', () => {
    const s = defaultScene();
    expect(validateScene(s).ok).toBe(true);
    expect(s.entities.map((e) => e.id)).toEqual([
      DEFAULT_ENTITY_IDS.particles,
      DEFAULT_ENTITY_IDS.grid,
      DEFAULT_ENTITY_IDS.sun,
      DEFAULT_ENTITY_IDS.mainCamera, // C402: no Orbit Camera actor
      DEFAULT_ENTITY_IDS.postProcess, // P401
      ...LEGACY_VFX_LANES.map((l) => l.lane), // G1d
    ]);
    expect(roleSpecOf(s.entities[2]!)).toMatchObject({ type: 'light', sub: 'directional' });
    expect(roleSpecOf(s.entities[0]!)).toEqual(
      roleSpec('particles', undefined, { lane: FREE_PARTICLES_LANE, enabled: true }),
    );
    expect(roleSpecOf(s.entities[1]!)).toEqual(roleSpec('grid', undefined, { enabled: true }));
    // S401: nothing of the iPhone extension (ids or types) in the core's default scene
    for (const e of s.entities) {
      expect(roleTypeOf(e)).not.toBe(IPHONE_SOURCE_ACTOR);
      expect(roleTypeOf(e)).not.toBe(IPHONE_CAMERA_ACTOR);
    }
    expect(JSON.stringify(s)).not.toContain('iphone');
    // C402: Live empty (the Main Camera's own view), an Orbit on the Main Camera itself
    const main = s.entities.find((e) => e.id === DEFAULT_ENTITY_IDS.mainCamera)!;
    expect(roleDataOf(main)['live']).toBeNull();
    expect(findComponent(main, 'orbit')?.data).toEqual({
      target: null,
      distance: { param: 'camera.orbitDistance' },
      yaw: { param: 'camera.orbitYaw' },
      pitch: { param: 'camera.orbitPitch' },
      lag: 0,
    });
    // fresh copies: editing one never changes the next
    roleDataOf(s.entities[1]!)['enabled'] = false;
    expect(roleDataOf(defaultScene().entities[1]!)['enabled']).toBe(true);
  });
});

describe('primary component data validation (SC02 fields, A401, V604)', () => {
  it('accepts grid / particles with and without enabled', () => {
    for (const a of [
      roleSpec('grid', undefined, { enabled: true }),
      roleSpec('grid', undefined, { enabled: false }),
      roleSpec('particles', undefined, { lane: 'pointcloud' }),
      roleSpec('particles', undefined, { lane: 'free-particles', enabled: false }),
      roleSpec('empty', undefined, {}),
      roleSpec('mesh', 'cube', { color: [1, 1, 1] }),
    ])
      expect(validateScene(scene(ent(a))).ok, JSON.stringify(a)).toBe(true);
  });

  it('refuses bad fields / sub-types with a message naming them', () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [roleSpec('grid', undefined, {}), /grid\.enabled/],
      [roleSpec('grid', undefined, { enabled: 1 }), /grid\.enabled/],
      [roleSpec('particles', undefined, { lane: '' }), /particles\.lane/],
      [roleSpec('particles', undefined, { lane: 3 }), /particles\.lane/],
      [roleSpec('particles', undefined, { lane: 'x', enabled: null }), /particles\.enabled/],
      [roleSpec('mesh', undefined, { color: [1, 1, 1] }), /mesh\.kind must be one of cube/],
      [roleSpec('mesh', 'cone', { color: [1, 1, 1] }), /mesh\.kind must be one of cube/],
      [item('grid', undefined), /component grid data must be an object/],
      [item('', {}), /type must be a non-empty string/],
      [{ ...item('grid', { enabled: true }), extra: 1 }, /unknown component key extra/],
    ];
    for (const [a, re] of cases) {
      const r = validateScene(scene(ent(a)));
      expect(r.ok, JSON.stringify(a)).toBe(false);
      if (!r.ok) expect(r.problem).toMatch(re);
    }
  });

  it('an edit op that breaks actor data is refused', () => {
    const s = defaultScene();
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: DEFAULT_ENTITY_IDS.grid,
        path: rolePathOf('grid', 'enabled'),
        value: 'off',
      }),
    ).toThrow(expect.objectContaining({ name: 'SceneOpError' }));
    const r = applySceneOp(s, {
      op: 'set',
      id: DEFAULT_ENTITY_IDS.grid,
      path: rolePathOf('grid', 'enabled'),
      value: false,
    });
    expect(roleDataOf(r.scene.entities[1]!)['enabled']).toBe(false);
  });

  it('componentEnabled: on unless enabled is false', () => {
    expect(componentEnabled({ enabled: true })).toBe(true);
    expect(componentEnabled({ lane: 'x' })).toBe(true);
    expect(componentEnabled({ enabled: false })).toBe(false);
    expect(componentEnabled(undefined)).toBe(true);
  });
});

describe('default light (T414)', () => {
  it('rotationFromZ maps local +Z to the direction (the world matrix +Z column)', () => {
    for (const d of [DEFAULT_SUN_FROM, [0, 0, 1], [1, 0, 0], [0, -1, 0.2]] as const) {
      const q = rotationFromZ(d);
      const s: Scene = {
        version: 8,
        entities: [
          testEntity({
            id: 'l',
            name: 'l',
            parent: null,
            transform: { t: [0, 0, 0], r: q, s: [1, 1, 1] },
            role: 'empty',
            data: {},
            components: [],
          }),
        ],
      };
      const m = worldMatrices(s).get('l')!;
      const l = Math.hypot(...d);
      for (let i = 0; i < 3; i++) expect(m[8 + i]).toBeCloseTo(d[i]! / l, 6); // world matrices are f32
    }
  });
});

describe('light castShadows (T415)', () => {
  const withLight = (light: unknown): unknown => ({
    version: 8,
    entities: [
      testEntity({
        id: 'l',
        name: 'l',
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
        role: 'light',
        sub: 'directional',
        data: light as JsonObject,
        components: [],
      }),
    ],
  });
  it('the default sun casts shadows', () => {
    const sun = defaultScene().entities.find((e) => e.id === DEFAULT_ENTITY_IDS.sun)!;
    expect(roleDataOf(sun)['castShadows']).toBe(true);
  });
  it('castShadows is optional and must be a boolean', () => {
    const base = { color: [1, 1, 1], intensity: 1 };
    expect(validateScene(withLight(base)).ok).toBe(true);
    expect(validateScene(withLight({ ...base, castShadows: false })).ok).toBe(true);
    const bad = validateScene(withLight({ ...base, castShadows: 'yes' }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.problem).toContain('light.castShadows');
  });
});

describe('sdf actor (T416)', () => {
  const withSdf = (sdf: unknown): unknown => ({
    version: 8,
    entities: [
      testEntity({
        id: 's',
        name: 's',
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
        role: 'sdf',
        data: sdf as JsonObject,
        components: [],
      }),
    ],
  });
  const base = { map: 'sphere.glsl', size: [0.5, 0.5, 0.5], color: [1, 1, 1] };
  it('references a map file in sdf/ and has a positive proxy size and a colour', () => {
    expect(validateScene(withSdf(base)).ok).toBe(true);
    expect(validateScene(withSdf({ ...base, enabled: false })).ok).toBe(true);
    expect(isSdfMapFile('my-blob_2.glsl')).toBe(true);
    for (const [bad, field] of [
      [{ ...base, map: '../x.glsl' }, 'sdf.map'],
      [{ ...base, map: 'sub/x.glsl' }, 'sdf.map'],
      [{ ...base, map: 'x.frag' }, 'sdf.map'],
      [{ ...base, size: [0.5, 0, 0.5] }, 'sdf.size'],
      [{ ...base, size: [0.5, 0.5] }, 'sdf.size'],
      [{ ...base, color: [1, 1] }, 'sdf.color'],
      [{ ...base, enabled: 1 }, 'sdf.enabled'],
    ] as const) {
      const r = validateScene(withSdf(bad));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.problem).toContain(field);
    }
  });
});

describe('default Main Camera pose (P404)', () => {
  it('sits where its Orbit starts, looking at the origin (Edit = the first Play frame)', async () => {
    const { defaultOrbitStartTransform, localMatrix } = await import('./index');
    const tr = defaultOrbitStartTransform();
    const m = localMatrix(tr);
    const eye = [m[12]!, m[13]!, m[14]!];
    const len = Math.hypot(...eye);
    expect(len).toBeCloseTo(4, 6);
    // +Z column (the camera looks along -Z) points from the origin to the eye
    for (let k = 0; k < 3; k++) expect(m[8 + k]!).toBeCloseTo(eye[k]! / len, 6);
    // +X column stays horizontal (no roll)
    expect(m[1]!).toBeCloseTo(0, 6);
    // V605: Euler degrees (YXZ): pitch down by the orbit pitch, yaw by the orbit yaw, no roll
    expect(tr.r).toEqual([-25, 35, 0]);
    const main = defaultScene().entities.find((e) => e.id === DEFAULT_ENTITY_IDS.mainCamera)!;
    expect(main.transform).toEqual(tr);
  });
});
