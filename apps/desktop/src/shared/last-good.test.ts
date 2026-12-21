import { describe, expect, it } from 'vitest';
import {
  MAX_SCENE_FILE_BYTES,
  POST_PROCESS_ACTOR,
  defaultScene,
  postVolumeValues,
} from '@render-riff/scene';
import { cleanLastGood, emptyLastGood, parseLastGood, settingParams } from './last-good';
import { roleTypeOf, rot, testEntity } from '@render-riff/scene/src/test-builders';

describe('P402 setting params', () => {
  it('keeps only the settings (render resolution, dynamic resolution); live values and the LUT path are dropped', () => {
    expect(
      settingParams({
        'render.resolution': '4k',
        'render.dynamicResolution': true,
        'bloom.intensity': 3,
        'camera.orbitYaw': 20,
        'grade.lut.path': 'a.cube',
        'lighting.ambient': 0.5,
      }),
    ).toEqual({ 'render.resolution': '4k', 'render.dynamicResolution': true });
    expect(settingParams({})).toEqual({});
  });
});

describe('last-good document', () => {
  it('round trips sources and params', () => {
    const d = {
      version: 1,
      sources: { 'free.acceleration': 'vec3 a() {}' },
      params: { 'bloom.enabled': true, 'bloom.tint': [1, 0.5, 1], 'tonemap.mode': 'aces', x: 0.25 },
    };
    expect(parseLastGood(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });

  it('rejects other versions and non-objects', () => {
    expect(parseLastGood(null)).toBeNull();
    expect(parseLastGood('x')).toBeNull();
    expect(parseLastGood({ version: 2, sources: {}, params: {} })).toBeNull();
    expect(parseLastGood({ sources: {} })).toBeNull();
  });

  it('drops bad entries one by one instead of trusting the file', () => {
    const r = parseLastGood({
      version: 1,
      sources: { ok: 'text', bad: 5 },
      params: { a: 1, nan: Number.NaN, obj: {}, arr: [1, 'x'], ok: [1, 2] },
    });
    expect(r).toEqual({ version: 1, sources: { ok: 'text' }, params: { a: 1, ok: [1, 2] } });
  });

  it('a missing sources / params block is empty', () => {
    expect(parseLastGood({ version: 1 })).toEqual(emptyLastGood());
  });

  it('R413: keeps the stage-3 view open state when it is a boolean', () => {
    expect(parseLastGood({ version: 1, stage3Open: true })?.stage3Open).toBe(true);
    expect(parseLastGood({ version: 1, stage3Open: false })?.stage3Open).toBe(false);
    expect(parseLastGood({ version: 1, stage3Open: 1 })).toEqual(emptyLastGood());
    expect(cleanLastGood({ version: 1, stage3Open: true }).stage3Open).toBe(true);
  });

  it('R401: keeps the crash-loop marker only when it is exactly true', () => {
    expect(parseLastGood({ version: 1, restoring: true })?.restoring).toBe(true);
    expect(parseLastGood({ version: 1, restoring: 'yes' })).toEqual(emptyLastGood());
    expect(parseLastGood({ version: 1 })?.restoring).toBeUndefined();
  });

  it('SC01: keeps a valid scene, drops an invalid one or a bad name', () => {
    const scene = {
      version: 8,
      entities: [
        testEntity({
          id: 'a',
          name: 'Cube',
          parent: null,
          transform: { t: [0, 1, 0], r: rot(), s: [1, 1, 1] },
          role: 'mesh',
          sub: 'cube',
          data: { color: [1, 0, 0] },
          components: [],
        }),
      ],
    };
    expect(parseLastGood({ version: 1, scene: { name: 'main', scene } })?.scene).toEqual({
      name: 'main',
      scene,
    });
    const cyclic = { version: 8, entities: [{ ...scene.entities[0], parent: 'a' }] };
    expect(parseLastGood({ version: 1, scene: { name: 'main', scene: cyclic } })?.scene).toBe(
      undefined,
    );
    expect(parseLastGood({ version: 1, scene: { name: '../x', scene } })?.scene).toBe(undefined);
  });

  // R411 (review 4b A4)
  const bigScene = (bytes: number) => ({
    version: 8,
    entities: [
      testEntity({
        id: 'a',
        name: 'a',
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
        role: 'mesh',
        sub: 'cube',
        data: { color: [1, 1, 1], blob: 'x'.repeat(bytes) },
        components: [],
      }),
    ],
  });
  it("P401: an older mirror scene gets a Post Process Volume holding the same file's post params", () => {
    const v3 = {
      version: 3,
      entities: defaultScene().entities.filter((e) => roleTypeOf(e) !== POST_PROCESS_ACTOR),
    };
    const d = parseLastGood({
      version: 1,
      params: { 'bloom.intensity': 3, 'grade.lut.path': 'a.cube' },
      scene: { name: 'main', scene: v3 },
    });
    const vol = d!.scene!.scene.entities.find((e) => roleTypeOf(e) === POST_PROCESS_ACTOR)!;
    const got = postVolumeValues(vol);
    expect(got.values['bloom.intensity']).toBe(3);
    expect(got.lutPath).toBe('a.cube');
  });
  it('drops a scene too large for a scene file (same 4 MB cap)', () => {
    const small = parseLastGood({ version: 1, scene: { name: 'main', scene: bigScene(10) } });
    expect(small?.scene?.name).toBe('main');
    const big = { version: 1, scene: { name: 'main', scene: bigScene(MAX_SCENE_FILE_BYTES) } };
    expect(parseLastGood(big)).toEqual(emptyLastGood());
  });
  it('a save writes the cleaned document, not the raw payload', () => {
    const raw = {
      version: 1,
      sources: { ok: 'text', bad: 5 },
      params: { a: 1 },
      extra: 'x'.repeat(1000),
      scene: { name: '../x', scene: bigScene(1) },
    };
    expect(cleanLastGood(raw)).toEqual({ version: 1, sources: { ok: 'text' }, params: { a: 1 } });
    expect(() => cleanLastGood({ version: 2 })).toThrow(/invalid last-good/);
  });
});
