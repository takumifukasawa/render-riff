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
import { DEFAULT_FULL_PASS_SETTINGS } from '@render-riff/features';
import type { ParamValue } from '@render-riff/params';
import { describe, expect, it } from 'vitest';
import { createPostParams, postSettings } from './post-params';
import { createPostVolumeOutput, syncPostVolume } from './post-volume';
import { roleDataOf, rolePathOf, rot, testEntity } from '@render-riff/scene/src/test-builders';

const r = createCoreRegistry();

describe('syncPostVolume: the full pass (FP1)', () => {
  const volumeScene = (fullpass: Record<string, unknown>): Scene => ({
    version: 8,
    entities: [
      testEntity({
        id: 'v',
        name: 'v',
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
        role: POST_PROCESS_ACTOR,
        data: { ...postProcessData(), fullpass },
        components: [],
      }),
    ],
  });
  const start = () => {
    const params = createPostParams();
    const o = createPostVolumeOutput();
    let revision = 0;
    return {
      params,
      full: () => postSettings(params).fullPass!(),
      sync: (scene: Scene) =>
        syncPostVolume(
          o,
          { scene, revision: ++revision, source: 'editor' },
          { set: (id, v) => void params.set(id, v as ParamValue), lut: () => {} },
          r,
        ),
    };
  };

  it('an authored change reaches the pass; a live move stays until its field is edited', () => {
    const s = start();
    s.sync(volumeScene({ enabled: true, mode: 'post', blend: 'add', scale: 0.5, p3: 0.25 }));
    expect(s.full()).toMatchObject({ enabled: true, mode: 'post', blend: 'add', scale: 0.5 });
    expect(s.full().params[3]).toBe(0.25);
    s.params.set('fullpass.p3', 0.9); // MIDI
    s.sync(volumeScene({ enabled: true, mode: 'scene', p3: 0.25 }));
    expect(s.full()).toMatchObject({ enabled: true, mode: 'scene', blend: 'replace', scale: 1 });
    expect(s.full().params[3]).toBe(0.9);
    s.sync(volumeScene({ enabled: true, mode: 'scene', p3: 0.5 }));
    expect(s.full().params[3]).toBe(0.5);
  });

  it("another scene's volume, one without the fields, or no volume turns it off", () => {
    const on = volumeScene({ enabled: true, mode: 'post' });
    const other = volumeScene({});
    other.entities[0]!.id = 'w';
    delete (roleDataOf(other.entities[0]!) as Record<string, unknown>)['fullpass'];
    for (const next of [other, { version: 8, entities: [] } as Scene]) {
      const s = start();
      s.sync(on);
      s.params.set('fullpass.p0', 1);
      s.sync(next);
      expect(s.full()).toEqual(DEFAULT_FULL_PASS_SETTINGS);
      s.sync(on);
      expect(s.full()).toMatchObject({ enabled: true, mode: 'post' });
    }
  });
});

describe('syncPostVolume (RB02)', () => {
  it('a script write over a {param} field gives the live param back when the writer goes', () => {
    const base: Scene = {
      version: 8,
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
