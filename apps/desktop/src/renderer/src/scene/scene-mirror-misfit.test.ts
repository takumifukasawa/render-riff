// SB03b: the output never stalls on a snapshot whose project component values no longer fit their
// script's schema: they are read as the default, and the editor's repair ops then apply.
import { afterEach, describe, expect, it } from 'vitest';
import {
  componentList,
  defineComponent,
  prop,
  propsMeta,
  syncProjectComponentTypes,
  type Scene,
} from '@render-riff/scene';
import { appSceneRegistry } from './app-registry';
import { createSceneMirror, opsSceneMirror, snapshotSceneMirror } from './scene-mirror';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

const Spin = defineComponent({
  id: 'sb03b-mirror',
  props: { speed: prop.number({ default: 1, max: 5 }) },
});
const scene = (speed: unknown): Scene => ({
  version: 7,
  entities: [
    testEntity({
      id: 'e1',
      name: 'Cube',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [1, 1, 1] },
      components: componentList([Spin.id, { speed }]),
    }),
  ],
});
const empty: Scene = { version: 7, entities: [] };

afterEach(() => void syncProjectComponentTypes(appSceneRegistry, []));

describe('scene mirror with a misfit project value (SB03b)', () => {
  it('accepts the snapshot with the default in place and applies the repair op after it', () => {
    syncProjectComponentTypes(appSceneRegistry, [{ id: Spin.id, props: propsMeta(Spin) }]);
    const m = createSceneMirror();
    expect(snapshotSceneMirror(m, { name: 'main', seq: 1, scene: scene(9), runtime: empty })).toBe(
      true,
    );
    expect(m.scene.entities[0]!.components.at(-1)!.data).toEqual({ speed: 1 });
    const id = m.scene.entities[0]!.components.at(-1)!.id;
    const op = {
      op: 'set' as const,
      id: 'e1',
      path: ['components'],
      value: [{ id, type: Spin.id, data: { speed: 1 } }],
    };
    expect(opsSceneMirror(m, { seq: 2, layer: 'scene', ops: [op] })).toBe('applied');
  });

  it('still refuses a snapshot that is invalid for another reason', () => {
    syncProjectComponentTypes(appSceneRegistry, [{ id: Spin.id, props: propsMeta(Spin) }]);
    const m = createSceneMirror();
    const bad = scene(9);
    bad.entities[0]!.parent = 'nobody';
    expect(snapshotSceneMirror(m, { name: 'main', seq: 1, scene: bad, runtime: empty })).toBe(
      false,
    );
    expect(
      snapshotSceneMirror(m, { name: 'main', seq: 1, scene: 42 as never, runtime: empty }),
    ).toBe(false);
  });
});
