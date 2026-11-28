import { describe, expect, it } from 'vitest';
import {
  applySceneOp,
  componentEnabled,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  DEFAULT_SUN_FROM,
  rotationFromZ,
  worldMatrices,
  FREE_PARTICLES_LANE,
  SceneOpError,
  validateScene,
  isSdfMapFile,
  type Entity,
  type Scene,
} from './index';

const ent = (components: Record<string, unknown>): Entity =>
  ({
    id: 'a',
    name: 'a',
    parent: null,
    transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    components,
  }) as Entity;
const scene = (e: Entity): Scene => ({ version: 1, entities: [e] });

describe('default scene (SC02)', () => {
  it('validates and holds the particles, grid, capture source and (T414) light entities', () => {
    const s = defaultScene();
    expect(validateScene(s).ok).toBe(true);
    expect(s.entities.map((e) => e.id)).toEqual([
      DEFAULT_ENTITY_IDS.particles,
      DEFAULT_ENTITY_IDS.grid,
      DEFAULT_ENTITY_IDS.captureSource,
      DEFAULT_ENTITY_IDS.sun,
    ]);
    expect(s.entities[3]!.components.light?.kind).toBe('directional');
    expect(s.entities[0]!.components.vfxLane).toEqual({ lane: FREE_PARTICLES_LANE, enabled: true });
    expect(s.entities[1]!.components.grid).toEqual({ enabled: true });
    expect(s.entities[2]!.components.captureSource).toEqual({ enabled: true });
    // fresh copies: editing one never changes the next
    s.entities[1]!.components.grid!.enabled = false;
    expect(defaultScene().entities[1]!.components.grid!.enabled).toBe(true);
  });
});

describe('component validation (SC02)', () => {
  it('accepts grid / captureSource / vfxLane with and without enabled', () => {
    for (const c of [
      { grid: { enabled: true } },
      { grid: { enabled: false } },
      { captureSource: { enabled: true } },
      { vfxLane: { lane: 'pointcloud' } },
      { vfxLane: { lane: 'free-particles', enabled: false } },
    ])
      expect(validateScene(scene(ent(c))).ok, JSON.stringify(c)).toBe(true);
  });

  it('refuses bad fields with a message naming them', () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ grid: {} }, /grid\.enabled/],
      [{ grid: { enabled: 1 } }, /grid\.enabled/],
      [{ captureSource: { enabled: 'yes' } }, /captureSource\.enabled/],
      [{ vfxLane: { lane: '' } }, /vfxLane\.lane/],
      [{ vfxLane: { lane: 3 } }, /vfxLane\.lane/],
      [{ vfxLane: { lane: 'x', enabled: null } }, /vfxLane\.enabled/],
    ];
    for (const [c, re] of cases) {
      const r = validateScene(scene(ent(c)));
      expect(r.ok, JSON.stringify(c)).toBe(false);
      if (!r.ok) expect(r.problem).toMatch(re);
    }
  });

  it('an edit op that breaks a new component is refused', () => {
    const s = defaultScene();
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: DEFAULT_ENTITY_IDS.grid,
        path: ['components', 'grid', 'enabled'],
        value: 'off',
      }),
    ).toThrow(SceneOpError);
    const r = applySceneOp(s, {
      op: 'set',
      id: DEFAULT_ENTITY_IDS.grid,
      path: ['components', 'grid', 'enabled'],
      value: false,
    });
    expect(r.scene.entities[1]!.components.grid!.enabled).toBe(false);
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
        version: 1,
        entities: [
          {
            id: 'l',
            name: 'l',
            parent: null,
            transform: { t: [0, 0, 0], r: q, s: [1, 1, 1] },
            components: {},
          },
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
    version: 1,
    entities: [
      {
        id: 'l',
        name: 'l',
        parent: null,
        transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        components: { light },
      },
    ],
  });
  it('the default sun casts shadows', () => {
    const sun = defaultScene().entities.find((e) => e.id === DEFAULT_ENTITY_IDS.sun)!;
    expect(sun.components.light?.castShadows).toBe(true);
  });
  it('castShadows is optional and must be a boolean', () => {
    const base = { kind: 'directional', color: [1, 1, 1], intensity: 1 };
    expect(validateScene(withLight(base)).ok).toBe(true);
    expect(validateScene(withLight({ ...base, castShadows: false })).ok).toBe(true);
    const bad = validateScene(withLight({ ...base, castShadows: 'yes' }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.problem).toContain('light.castShadows');
  });
});

describe('sdf component (T416)', () => {
  const withSdf = (sdf: unknown): unknown => ({
    version: 1,
    entities: [
      {
        id: 's',
        name: 's',
        parent: null,
        transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        components: { sdf },
      },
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
