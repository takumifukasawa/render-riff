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
  actor: { type: 'empty', data: {} },
  components: [],
});
const scene = (...entities: Entity[]): Scene => ({ version: 5, entities });

describe('validateScene', () => {
  it('accepts a good scene (with components and source)', () => {
    const a = ent('a');
    a.actor = {
      type: 'light',
      sub: 'point',
      data: { color: [1, 1, 1], intensity: { param: 'x.y' } },
    };
    a.components.push({
      id: 'c-follow',
      type: 'follow',
      data: { target: 'b', positionLag: 0, rotationLag: 0.5 },
    });
    a.source = 'prefab:lamp';
    expect(validateScene(scene(a, ent('b', 'a')))).toEqual({
      ok: true,
      scene: scene(a, ent('b', 'a')),
    });
  });
  it.each<[string, unknown, RegExp]>([
    ['not an object', 3, /not an object/],
    ['a wrong version', { version: 1, entities: [] }, /version/],
    ['entities not an array', { version: 5, entities: {} }, /array/],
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
      'a component that is not an object',
      scene({ ...ent('a'), components: [{ id: 'c', type: 'blob', data: 3 }] } as unknown as Entity),
      /component blob data must be an object/,
    ],
    [
      'an actor type used as a component',
      scene({
        ...ent('a'),
        components: [{ id: 'c', type: 'mesh', data: { color: [1, 1, 1] } }],
      } as unknown as Entity),
      /actor type, not a component/,
    ],
    [
      'no actor',
      scene({ ...ent('a'), actor: undefined } as unknown as Entity),
      /actor must be an object/,
    ],
    [
      'a bad mesh',
      scene({
        ...ent('a'),
        actor: { type: 'mesh', sub: 'cone', data: { color: [1, 1, 1] } },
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
  // A401: `light` / `sdf` / `grid` / `vfxLane` keys are the actor (type + data), others components
  const ACTORS: Record<string, [string, string | undefined]> = {
    light: ['light', undefined],
    sdf: ['sdf', undefined],
    grid: ['grid', undefined],
    vfxLane: ['particles', undefined],
  };
  const withComponents = (components: Record<string, unknown>): unknown => {
    const e: Record<string, unknown> = { ...ent('a'), components: [] };
    for (const [k, v] of Object.entries(components)) {
      const actor = ACTORS[k];
      if (!actor) (e['components'] as unknown[]).push({ id: `c-${k}`, type: k, data: v });
      else {
        const { kind, ...data } = v as Record<string, unknown>;
        e['actor'] =
          kind === undefined && k === 'light'
            ? { type: actor[0], data }
            : k === 'light'
              ? { type: actor[0], sub: kind, data }
              : { type: actor[0], data: v };
      }
    }
    return scene(e as unknown as Entity);
  };
  const light = { kind: 'directional', color: [1, 1, 1], intensity: 1 };
  it.each<[string, Record<string, unknown>, RegExp]>([
    ['an empty light', { light: {} }, /light sub-type/],
    ['a light without colour / intensity', { light: { kind: 'directional' } }, /light\.color/],
    ['a light with an unknown kind', { light: { ...light, kind: 'tube' } }, /light sub-type/],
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
    ['an orbit without fields', { orbit: {} }, /orbit\.target/],
    [
      'an orbit with a string yaw',
      { orbit: { target: null, distance: 1, yaw: 'x', pitch: 0, lag: 0 } },
      /orbit\.yaw/,
    ],
    [
      'a follow with a negative lag',
      { follow: { target: 'a', positionLag: -1, rotationLag: 0 } },
      /follow\.positionLag/,
    ],
    ['a legacy camera component (C401: an actor type now)', { camera: {} }, /actor type/],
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
    ['a vfx lane without lane', { vfxLane: { enabled: true } }, /particles\.lane/],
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
      actor: { type: 'sdf', data: { map, size: [1, 1, 1], color: [1, 1, 1] } },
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
    [
      'an orbit on params',
      { orbit: { target: null, distance: 4, yaw: { param: 'camera.orbitYaw' }, pitch: 0, lag: 0 } },
    ],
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
    expect(JSON.parse(text)).toEqual({ kind: 'render-riff.scene', version: 3, scene: s });
    expect(parseSceneFile(text)).toEqual({ ok: true, scene: s });
  });
  it.each<[string, string, RegExp]>([
    ['not JSON', '{', /not JSON/],
    ['a foreign file', JSON.stringify({ version: 2, entities: [] }), /not a scene file/],
    [
      'a newer version',
      JSON.stringify({ kind: 'render-riff.scene', version: 5, scene: emptyScene() }),
      /newer/,
    ],
    [
      'a newer scene state in a current envelope',
      JSON.stringify({
        kind: 'render-riff.scene',
        version: 3,
        scene: { version: 6, entities: [] },
      }),
      /newer scene version 6/,
    ],
    [
      'an invalid scene',
      JSON.stringify({ kind: 'render-riff.scene', version: 2, scene: scene(ent('a', 'x')) }),
      /invalid scene/,
    ],
  ])('reports %s as a problem', (_what, text, problem) => {
    const r = parseSceneFile(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(problem);
  });
  it('writes numeric arrays on one line and everything else as 2-space JSON', () => {
    const a = ent('a');
    a.actor = { type: 'light', sub: 'point', data: { color: [1, 0.5, 0], intensity: 2 } };
    const text = serializeSceneFile(scene(a));
    expect(text).toBe(
      [
        '{',
        '  "kind": "render-riff.scene",',
        '  "version": 3,',
        '  "scene": {',
        '    "version": 5,',
        '    "entities": [',
        '      {',
        '        "id": "a",',
        '        "name": "a",',
        '        "parent": null,',
        '        "transform": {',
        '          "t": [0, 0, 0],',
        '          "r": [0, 0, 0, 1],',
        '          "s": [1, 1, 1]',
        '        },',
        '        "actor": {',
        '          "type": "light",',
        '          "sub": "point",',
        '          "data": {',
        '            "color": [1, 0.5, 0],',
        '            "intensity": 2',
        '          }',
        '        },',
        '        "components": []',
        '      }',
        '    ]',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  });
  it('writes the same bytes whatever the key insertion order was', () => {
    const e = ent('a');
    const shuffled = {
      components: [],
      actor: { data: { z: 1, a: [1, 2] }, type: 'empty' },
      transform: { s: [1, 1, 1], t: [0, 0, 0], r: [0, 0, 0, 1] },
      parent: null,
      name: 'a',
      id: 'a',
    } as unknown as Entity;
    e.actor = { type: 'empty', data: { a: [1, 2], z: 1 } };
    expect(serializeSceneFile(scene(shuffled))).toBe(serializeSceneFile(scene(e)));
  });
  it('reads a file of the previous envelope version (2: pretty arrays) and rewrites it as 3', () => {
    const s = scene(ent('a'), ent('b', 'a'));
    const v2 = JSON.stringify({ kind: 'render-riff.scene', version: 2, scene: s }, null, 2);
    expect(v2).toContain('"t": [\n'); // pre-bump layout: one number per line
    const r = parseSceneFile(v2);
    expect(r).toEqual({ ok: true, scene: s });
    if (r.ok) expect(JSON.parse(serializeSceneFile(r.scene))['version']).toBe(3);
  });
  it('names the file and the JSON path of a problem', () => {
    const bad = scene(ent('a'), {
      ...ent('b'),
      transform: { t: [0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    } as unknown as Entity);
    const text = serializeSceneFile(bad);
    const r = parseSceneFile(text, {}, 'scenes/main.scene.json');
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.problem).toMatch(
        /^scenes\/main\.scene\.json: \$\.scene\.entities\[1\]\.transform\.t: invalid scene: /,
      );
    const light = scene({
      ...ent('l'),
      actor: { type: 'light', sub: 'point', data: { color: [1, 1], intensity: 1 } },
    });
    const r2 = parseSceneFile(serializeSceneFile(light), {}, 'x.scene.json');
    if (!r2.ok) expect(r2.problem).toContain('$.scene.entities[0].actor.data.color');
    const r3 = parseSceneFile('{', {}, 'x.scene.json');
    if (!r3.ok) expect(r3.problem).toMatch(/^x\.scene\.json: \$: not JSON/);
    expect(r2.ok || r3.ok).toBe(false);
  });
  it('names files scenes/<name>.scene.json and refuses path tricks', () => {
    expect(sceneFileName('main')).toBe('scenes/main.scene.json');
    for (const bad of ['../x', 'a/b', '', 'x'.repeat(65), 'a.b'])
      expect(() => sceneFileName(bad)).toThrow(/invalid scene name/);
  });
});
