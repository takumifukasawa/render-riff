import { describe, expect, it } from 'vitest';
import {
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
