import { describe, expect, it, vi } from 'vitest';
import { defaultScene, rotationFromZ, type Entity, type Scene } from '@render-riff/scene';
import {
  LIGHT_FLOATS,
  LIGHT_KIND_POINT,
  LIGHT_KIND_SPOT,
} from '@render-riff/render-graph/standard';
import { spotConeScaleOffset } from '@render-riff/render-graph/standard';
import { srgbToLinear } from '@render-riff/gpu-pass';
import { createSceneLights, sceneLightRecords, syncSceneLights } from './scene-lights';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

const empty = (): Scene => ({ version: 6, entities: [] });
/** A401: `l` is the v1-style light (kind = the sub-type, the rest = the actor data). */
type LightIn = { kind: string } & Record<string, unknown>;
const light = (id: string, l: LightIn, t: Entity['transform']): Entity => {
  const { kind, ...data } = l;
  return testEntity({
    id,
    name: id,
    parent: null,
    transform: t,
    role: 'light',
    sub: kind,
    data: data,
    components: [],
  });
};

describe('point light range (G402)', () => {
  const at = { t: [0, 2, 0], r: rot(), s: [1, 1, 1] } as Entity['transform'];
  const rangeOf = (data: Record<string, unknown>) => {
    const sl = createSceneLights();
    const scene: Scene = {
      version: 6,
      entities: [light('p', { kind: 'point', color: [1, 1, 1], intensity: 1, ...data }, at)],
    };
    syncSceneLights(sl, { scene, runtime: empty(), revision: 1 });
    return sl.list.data[7];
  };
  it('packs the range; a point light without the field reads as 0 (no limit)', () => {
    expect(rangeOf({ range: 6 })).toBe(6);
    expect(rangeOf({})).toBe(0);
    expect(rangeOf({ range: 0 })).toBe(0);
  });
  it('V604: a light switched off (enabled: false) gives no light; absent / true = on', () => {
    const sl = createSceneLights();
    const lamp = (id: string, enabled?: boolean) =>
      light(
        id,
        {
          kind: 'point',
          color: [1, 1, 1],
          intensity: 1,
          ...(enabled === undefined ? {} : { enabled }),
        },
        at,
      );
    const scene: Scene = { version: 6, entities: [lamp('a'), lamp('b', false), lamp('c', true)] };
    syncSceneLights(sl, { scene, runtime: empty(), revision: 1 });
    expect(sl.list.count).toBe(2);
  });
  it('a negative range is an unreadable light (skipped)', () => {
    const sl = createSceneLights();
    const scene: Scene = {
      version: 6,
      entities: [light('p', { kind: 'point', color: [1, 1, 1], intensity: 1, range: -2 }, at)],
    };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    syncSceneLights(sl, { scene, runtime: empty(), revision: 1 });
    expect(sl.list.count).toBe(0);
  });
});

describe('scene lights (T414)', () => {
  it('the default scene has one directional light pointing from its +Z axis', () => {
    const { lights } = sceneLightRecords({ scene: defaultScene(), runtime: empty(), revision: 1 });
    expect(lights).toHaveLength(1);
    const d = lights[0]!.direction!;
    const l = Math.hypot(0.4, 0.8, 0.3);
    [0.4, 0.8, 0.3].forEach((v, i) => expect(d[i]).toBeCloseTo(v / l, 5));
    expect(lights[0]!.intensity).toBe(3);
  });

  it('linearises the sRGB colour, takes point positions, resolves param intensities each frame', () => {
    const s: Scene = {
      version: 6,
      entities: [
        light(
          'p',
          { kind: 'point', color: [0.5, 1, 0], intensity: { param: 'x.k' } },
          { t: [1, 2, 3], r: rot(), s: [1, 1, 1] },
        ),
        light(
          'd',
          { kind: 'directional', color: [1, 1, 1], intensity: 2 },
          { t: [0, 0, 0], r: rotationFromZ([0, 1, 0]), s: [1, 1, 1] },
        ),
      ],
    };
    let k = 5;
    const sl = createSceneLights();
    const src = { scene: s, runtime: empty(), revision: 7 };
    expect(syncSceneLights(sl, src, () => k)).toBe(true);
    const d = sl.list.data;
    expect(d[0]).toBeCloseTo(srgbToLinear(0.5) * 5, 6);
    expect(d[3]).toBe(LIGHT_KIND_POINT);
    expect(Array.from(d.slice(8, 11))).toEqual([1, 2, 3]);
    expect(d[LIGHT_FLOATS + 5]).toBeCloseTo(1, 6);
    // a param reference re-packs every frame (no revision change)
    k = 1;
    expect(syncSceneLights(sl, src, () => k)).toBe(true);
    expect(sl.list.data[0]).toBeCloseTo(srgbToLinear(0.5), 6);
    // literal-only scenes repack only on a revision change
    const lit = { scene: defaultScene(), runtime: empty(), revision: 1 };
    expect(syncSceneLights(sl, lit)).toBe(true);
    expect(syncSceneLights(sl, lit)).toBe(false);
    expect(syncSceneLights(sl, null)).toBe(true);
    expect(sl.list.count).toBe(0);
  });
});

describe('scene lights: spot (A402)', () => {
  const spot = (extra: Record<string, unknown> = {}): LightIn => ({
    kind: 'spot',
    color: [1, 1, 1],
    intensity: 2,
    range: 8,
    innerAngle: 0.2,
    outerAngle: 0.5,
    ...extra,
  });
  it('packs position, the axis (local +Z = to the light), range and the cone; never the shadow', () => {
    const scene: Scene = {
      version: 6,
      entities: [
        light('s', spot({ castShadows: true }), {
          t: [1, 3, 2],
          r: rotationFromZ([0, 1, 0]),
          s: [1, 1, 1],
        }),
      ],
    };
    const sl = createSceneLights();
    syncSceneLights(sl, { scene, runtime: empty(), revision: 1 });
    const d = sl.list.data;
    expect(sl.list.count).toBe(1);
    expect(d[3]).toBe(LIGHT_KIND_SPOT);
    expect(d[0]).toBeCloseTo(2, 6);
    expect(Array.from(d.slice(4, 7)).map((v) => Math.round(v * 1e5) / 1e5)).toEqual([0, 1, 0]);
    expect(d[7]).toBe(8);
    expect(Array.from(d.slice(8, 11))).toEqual([1, 3, 2]);
    const [scale, offset] = spotConeScaleOffset(0.2, 0.5);
    expect(d[12]).toBeCloseTo(scale, 4);
    expect(d[13]).toBeCloseTo(offset, 4);
    expect(sl.list.shadow).toBe(-1);
  });
  it('a spot without cone fields is skipped with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = spot();
    delete bad['outerAngle'];
    const scene: Scene = {
      version: 6,
      entities: [light('s', bad, { t: [0, 0, 0], r: rot(), s: [1, 1, 1] })],
    };
    const sl = createSceneLights();
    syncSceneLights(sl, { scene, runtime: empty(), revision: 1 });
    expect(sl.list.count).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('scene lights: shadow light (T415)', () => {
  const id = {
    t: [0, 0, 0] as [number, number, number],
    r: rot() as [number, number, number, number],
    s: [1, 1, 1] as [number, number, number],
  };
  it('the default sun is the shadow light', () => {
    const s = createSceneLights();
    syncSceneLights(s, { scene: defaultScene(), runtime: empty(), revision: 1 });
    expect(s.list.shadow).toBe(0);
  });
  it('the first directional light without castShadows: false casts; absent = on', () => {
    const scene: Scene = {
      version: 6,
      entities: [
        light('p', { kind: 'point', color: [1, 1, 1], intensity: 1 }, id),
        light(
          'off',
          { kind: 'directional', color: [1, 1, 1], intensity: 1, castShadows: false },
          id,
        ),
        light('on', { kind: 'directional', color: [1, 1, 1], intensity: 1 }, id),
      ],
    };
    const s = createSceneLights();
    syncSceneLights(s, { scene, runtime: empty(), revision: 1 });
    expect(s.list.shadow).toBe(2);
    const none: Scene = { version: 6, entities: scene.entities.slice(0, 2) };
    syncSceneLights(s, { scene: none, runtime: empty(), revision: 2 });
    expect(s.list.shadow).toBe(-1);
  });
});

describe('scene lights: unreadable light fields (R411, review 4b A1)', () => {
  const id = {
    t: [0, 0, 0] as [number, number, number],
    r: rot() as [number, number, number, number],
    s: [1, 1, 1] as [number, number, number],
  };
  const bad = (l: unknown): LightIn => l as LightIn;
  it('skips a light without intensity / colour (no throw), keeps the good ones, warns once per entity', () => {
    const scene: Scene = {
      version: 6,
      entities: [
        light('empty', bad({}), id),
        light('noIntensity', bad({ kind: 'directional', color: [1, 1, 1] }), id),
        light('nullIntensity', bad({ kind: 'point', color: [1, 1, 1], intensity: null }), id),
        light('red', bad({ kind: 'point', color: 'red', intensity: 1 }), id),
        light('ok', { kind: 'point', color: [1, 1, 1], intensity: 2 }, id),
      ],
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const s = createSceneLights();
      expect(() => syncSceneLights(s, { scene, runtime: empty(), revision: 1 })).not.toThrow();
      expect(s.list.count).toBe(1);
      expect(s.revision).toBe(1);
      expect(warn).toHaveBeenCalledTimes(4);
      // a later revision with the same bad entities does not warn again
      syncSceneLights(s, { scene, runtime: empty(), revision: 2 });
      expect(warn).toHaveBeenCalledTimes(4);
    } finally {
      warn.mockRestore();
    }
  });
  it('an unresolved or non-finite param intensity packs as 1, not NaN', () => {
    const scene: Scene = {
      version: 6,
      entities: [light('p', { kind: 'point', color: [1, 1, 1], intensity: { param: 'x.k' } }, id)],
    };
    const { lights } = sceneLightRecords({ scene, runtime: empty(), revision: 1 }, () => NaN);
    expect(lights[0]!.intensity).toBe(1);
  });
});
