import {
  applySceneOp,
  createCoreRegistry,
  createOverrides,
  dropOwnerOverrides,
  effective,
  POST_PROCESS_ACTOR,
  postProcessData,
  writeOverride,
  type Scene,
} from '@render-riff/scene';
import { describe, expect, it } from 'vitest';
import { createPostVolumeOutput, syncPostVolume } from './post-volume';
import { rolePathOf, rot, testEntity } from '@render-riff/scene/src/test-builders';

const r = createCoreRegistry();

describe('syncPostVolume (RB02)', () => {
  it('a script write over a {param} field gives the live param back when the writer goes', () => {
    const base: Scene = {
      version: 6,
      entities: [
        testEntity({
          id: 'v',
          name: 'v',
          parent: null,
          transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
          role: POST_PROCESS_ACTOR,
          data: postProcessData(),
          components: [],
        }),
      ],
    };
    const authored = applySceneOp(
      base,
      {
        op: 'set',
        id: 'v',
        path: rolePathOf('postProcess', 'bloom', 'intensity'),
        value: { param: 'bloom.intensity' },
      },
      { registry: r },
    ).scene;
    const live: Record<string, unknown> = { 'bloom.intensity': 2.5 };
    const sink = {
      set: (id: string, v: unknown) => void (live[id] = v),
      lut: () => {},
      get: (id: string) => live[id] as number | undefined,
    };
    const o = createPostVolumeOutput();
    let revision = 0;
    const sync = (scene: Scene) =>
      syncPostVolume(o, { scene, revision: ++revision, source: 'editor' }, sink, r, authored);
    sync(authored);
    const ov = createOverrides();
    writeOverride(
      ov,
      'w',
      authored.entities[0]!,
      rolePathOf(authored.entities[0]!, 'bloom', 'intensity'),
      7,
      undefined,
      r,
    );
    sync(effective(authored, ov.patch));
    expect(live['bloom.intensity']).toBe(7);
    dropOwnerOverrides(ov, 'w'); // Stop
    sync(effective(authored, ov.patch));
    expect(live['bloom.intensity']).toBe(2.5);
  });
});
