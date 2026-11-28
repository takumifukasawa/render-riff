import { describe, expect, it } from 'vitest';
import {
  MAX_SDF_MAP_FILES,
  emptyScene,
  parseSceneFile,
  sceneFileName,
  serializeSceneFile,
  validateScene,
  type Entity,
  type Scene,
} from './index';

const ent = (id: string, parent: string | null = null): Entity => ({
  id,
  name: id,
  parent,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  components: {},
});
const scene = (...entities: Entity[]): Scene => ({ version: 1, entities });

describe('validateScene', () => {
  it('accepts a good scene (with components and source)', () => {
    const a = ent('a');
    a.components.mesh = { primitive: 'cube', color: [1, 0.5, 0] };
    a.components.light = { kind: 'point', color: [1, 1, 1], intensity: { param: 'x.y' } };
    a.source = 'prefab:lamp';
    expect(validateScene(scene(a, ent('b', 'a')))).toEqual({
      ok: true,
      scene: scene(a, ent('b', 'a')),
    });
  });
  it.each<[string, unknown, RegExp]>([
    ['not an object', 3, /not an object/],
    ['a wrong version', { version: 2, entities: [] }, /version/],
    ['entities not an array', { version: 1, entities: {} }, /array/],
    ['a duplicate id', scene(ent('a'), ent('a')), /duplicate/],
    ['a missing parent', scene(ent('a', 'x')), /does not exist/],
    ['a parent cycle', scene(ent('a', 'b'), ent('b', 'a')), /cycle/],
    ['a self parent', scene(ent('a', 'a')), /cycle/],
    [
      'a bad transform',
      scene({
        ...ent('a'),
        transform: { t: [0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      } as unknown as Entity),
      /transform\.t/,
    ],
    ['an unknown key', scene({ ...ent('a'), extra: 1 } as unknown as Entity), /unknown key/],
    [
      'an unknown component',
      scene({ ...ent('a'), components: { blob: {} } } as unknown as Entity),
      /unknown component/,
    ],
    [
      'a bad mesh',
      scene({
        ...ent('a'),
        components: { mesh: { primitive: 'cone', color: [1, 1, 1] } },
      } as unknown as Entity),
      /mesh/,
    ],
    ['an empty id', scene(ent('')), /id/],
  ])('rejects %s', (_what, raw, problem) => {
    const r = validateScene(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(problem);
  });

  // R411 (review 4b A1 / M1): every field a renderer reads is checked, so a hand-edited file
  // cannot make the output's per-frame packing throw.
  const withComponents = (components: Record<string, unknown>): unknown =>
    scene({ ...ent('a'), components } as unknown as Entity);
  const light = { kind: 'directional', color: [1, 1, 1], intensity: 1 };
  it.each<[string, Record<string, unknown>, RegExp]>([
    ['an empty light', { light: {} }, /light\.kind/],
    ['a light without colour / intensity', { light: { kind: 'directional' } }, /light\.color/],
    ['a light with an unknown kind', { light: { ...light, kind: 'spot' } }, /light\.kind/],
    ['a light with a string colour', { light: { ...light, color: 'red' } }, /light\.color/],
    ['a light with 2 colour numbers', { light: { ...light, color: [1, 1] } }, /light\.color/],
    ['a light with a null intensity', { light: { ...light, intensity: null } }, /intensity/],
    ['a light without intensity', { light: { kind: 'point', color: [1, 1, 1] } }, /intensity/],
    ['a light with a string intensity', { light: { ...light, intensity: '2' } }, /intensity/],
    ['a light with a bad param ref', { light: { ...light, intensity: { param: 3 } } }, /intensity/],
    [
      'a light with extra keys in the param ref',
      { light: { ...light, intensity: { param: 'a.b', x: 1 } } },
      /intensity/,
    ],
    ['a light with castShadows 1', { light: { ...light, castShadows: 1 } }, /castShadows/],
    ['a camera without fields', { camera: {} }, /camera\.fov/],
    [
      'a camera with an unknown role',
      { camera: { fov: 1, near: 0.1, far: 100, role: 'x' } },
      /camera\.role/,
    ],
    [
      'a camera with a string near',
      { camera: { fov: 1, near: '0', far: 1, role: 'game' } },
      /near/,
    ],
    ['an output without fields', { output: {} }, /output\.camera/],
    [
      'an output with a bad resolution',
      { output: { camera: null, resolution: '8K', scale: 1 } },
      /output\.resolution/,
    ],
    [
      'an output with scale 0',
      { output: { camera: 'cam', resolution: '1080p', scale: 0 } },
      /output\.scale/,
    ],
    ['a grid without enabled', { grid: {} }, /grid\.enabled/],
    ['a vfx lane without lane', { vfxLane: { enabled: true } }, /vfxLane\.lane/],
    [
      'an sdf with a folder map',
      { sdf: { map: '../x.glsl', size: [1, 1, 1], color: [1, 1, 1] } },
      /sdf\.map/,
    ],
  ])('rejects %s', (_what, components, problem) => {
    const r = validateScene(withComponents(components));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(problem);
  });
  it('caps the distinct SDF map files of a layer (R411, review 4b A3)', () => {
    const sdf = (id: string, map: string): Entity => ({
      ...ent(id),
      components: { sdf: { map, size: [1, 1, 1], color: [1, 1, 1] } },
    });
    const n = (count: number, distinct: number) =>
      scene(...Array.from({ length: count }, (_, i) => sdf(`e${i}`, `m${i % distinct}.glsl`)));
    expect(validateScene(n(MAX_SDF_MAP_FILES, MAX_SDF_MAP_FILES)).ok).toBe(true);
    expect(validateScene(n(40, 4)).ok).toBe(true); // many objects, few files
    const r = validateScene(n(MAX_SDF_MAP_FILES + 1, MAX_SDF_MAP_FILES + 1));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(/too many SDF map files/);
  });
  it.each<[string, Record<string, unknown>]>([
    ['a literal-intensity light', { light }],
    [
      'a param-intensity point light',
      {
        light: { kind: 'point', color: [0, 0, 0], intensity: { param: 'x.y' }, castShadows: false },
      },
    ],
    ['a game camera', { camera: { fov: { param: 'cam.fov' }, near: 0.1, far: 100, role: 'game' } }],
    ['an output', { output: { camera: 'cam', resolution: 'native', scale: 0.5 } }],
  ])('accepts %s', (_what, components) => {
    expect(validateScene(withComponents(components)).ok).toBe(true);
  });
});

describe('scene file envelope', () => {
  it('round-trips', () => {
    const s = scene(ent('a'), ent('b', 'a'));
    const text = serializeSceneFile(s);
    expect(text.endsWith('\n')).toBe(true);
    expect(JSON.parse(text)).toEqual({ kind: 'render-riff.scene', version: 1, scene: s });
    expect(parseSceneFile(text)).toEqual({ ok: true, scene: s });
  });
  it.each<[string, string, RegExp]>([
    ['not JSON', '{', /not JSON/],
    ['a foreign file', JSON.stringify({ version: 1, entities: [] }), /not a scene file/],
    [
      'a newer version',
      JSON.stringify({ kind: 'render-riff.scene', version: 2, scene: emptyScene() }),
      /newer/,
    ],
    [
      'an invalid scene',
      JSON.stringify({ kind: 'render-riff.scene', version: 1, scene: scene(ent('a', 'x')) }),
      /invalid scene/,
    ],
  ])('reports %s as a problem', (_what, text, problem) => {
    const r = parseSceneFile(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(problem);
  });
  it('names files scenes/<name>.scene.json and refuses path tricks', () => {
    expect(sceneFileName('main')).toBe('scenes/main.scene.json');
    for (const bad of ['../x', 'a/b', '', 'x'.repeat(65), 'a.b'])
      expect(() => sceneFileName(bad)).toThrow(/invalid scene name/);
  });
});
