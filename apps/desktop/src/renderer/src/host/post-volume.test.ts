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

const r = createCoreRegistry();

describe('syncPostVolume (RB02)', () => {
  it('a script write over a {param} field gives the live param back when the writer goes', () => {
    const base: Scene = {
      version: 5,
      entities: [
        {
          id: 'v',
          name: 'v',
          parent: null,
          transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
          actor: { type: POST_PROCESS_ACTOR, data: postProcessData() },
          components: [],
        },
      ],
    };
    const authored = applySceneOp(
      base,
      {
        op: 'set',
        id: 'v',
        path: ['actor', 'data', 'bloom', 'intensity'],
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
      ['actor', 'data', 'bloom', 'intensity'],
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
