import { describe, expect, it } from 'vitest';
import { asV5Entity, beforeVfxLanes } from './fixtures-v1';
import {
  applySceneOp,
  createCoreRegistry,
  createOverrides,
  createPostVolumeSync,
  defaultScene,
  dropOwnerOverrides,
  effective,
  DEFAULT_ENTITY_IDS,
  findPreset,
  migrateScene,
  NEUTRAL_POST_VALUES,
  parseSceneFile,
  POST_PROCESS_ACTOR,
  POST_PROCESS_FIELDS,
  postFieldRaw,
  postProcessData,
  postVolumeValues,
  presetEntity,
  presetGroups,
  readScene,
  stepPostVolumeSync,
  validateScene,
  winningPostVolume,
  writeOverride,
  type Entity,
  type Scene,
} from './index';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  roleTypeOf,
  rot,
  testEntity,
  withRole,
} from './test-builders';

const r = createCoreRegistry();

const vol = (id: string, data: object = {}, parent: string | null = null): Entity =>
  testEntity({
    id,
    name: id,
    parent,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: POST_PROCESS_ACTOR,
    data: { ...postProcessData(), ...data },
    components: [],
  });
const empty = (id: string, parent: string | null = null): Entity =>
  withRole(vol(id, {}, parent), roleSpec('empty', undefined, {}));
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });

/** The default scene as P401 found it (scene version 3: no volume). */
function defaultSceneV3(): Record<string, unknown> {
  const s = defaultScene();
  return {
    version: 3,
    entities: beforeVfxLanes(s.entities)
      .filter((e) => roleTypeOf(e) !== POST_PROCESS_ACTOR)
      .map(asV5Entity),
  };
}

describe('Post Process Volume type (P401)', () => {
  it('is a core type with an Add preset in Effects; a new volume holds the defaults', () => {
    const def = r.components.get(POST_PROCESS_ACTOR)!;
    expect(def.primary).toBe(true);
    expect(def.label).toBe('Post Process Volume');
    expect(def.owner).toBe('core');
    const p = findPreset(r, 'post-process-volume')!;
    expect(
      presetGroups(r)
        .find((g) => g.group === 'Effects')!
        .presets.map((x) => x.id),
    ).toContain(p.id);
    const e = presetEntity(r, p, 'v', p.label, null);
    expect(validateScene(scene(e), r).ok).toBe(true);
    expect(postVolumeValues(e).values).toEqual(
      Object.fromEntries(POST_PROCESS_FIELDS.map((f) => [f.id, f.default])),
    );
    expect(postFieldRaw(roleDataOf(e), 'grade.lut.path')).toBe('');
    expect(roleDataOf(e)['enabled']).toBe(true);
  });

  it('data is nested by the param id path', () => {
    const d = postProcessData({ 'bloom.intensity': 2.5, 'grade.recolor.amount': 0.3 });
    expect((d['bloom'] as Record<string, unknown>)['intensity']).toBe(2.5);
    expect(postFieldRaw(d, 'grade.recolor.amount')).toBe(0.3);
    expect(postFieldRaw(d, 'grade.user2')).toBe(0);
  });

  it('validates every field: a literal of its kind, its own {param}, or absent', () => {
    const ok = (data: object) => validateScene(scene(vol('v', data)), r).ok;
    expect(ok({})).toBe(true);
    expect(ok({ bloom: { intensity: { param: 'bloom.intensity' } } })).toBe(true);
    expect(ok({ bloom: {} })).toBe(true); // absent fields = defaults
    expect(ok({ bloom: { intensity: 'x' } })).toBe(false);
    expect(ok({ bloom: { intensity: { param: 'grade.blackout' } } })).toBe(false); // not its own
    expect(ok({ bloom: { levels: 2.5 } })).toBe(false);
    expect(ok({ bloom: { tint: [1, 1] } })).toBe(false);
    expect(ok({ tonemap: { mode: 'filmic' } })).toBe(false);
    expect(ok({ enabled: 1 })).toBe(false);
    expect(ok({ grade: { lut: { path: 3 } } })).toBe(false);
    const bad = validateScene(scene(vol('v', { tonemap: { mode: 'x' } })), r);
    expect(!bad.ok && bad.problem).toContain('postProcess.tonemap.mode');
  });
});

describe('the full fragment pass in the volume (FP1)', () => {
  const FULL = {
    'fullpass.enabled': false,
    'fullpass.mode': 'scene',
    'fullpass.blend': 'replace',
    'fullpass.scale': 1,
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`fullpass.p${i}`, 0])),
  };
  const fullOf = (values: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(values).filter(([id]) => id.startsWith('fullpass.')));

  it('a volume without the fields (a file of before) and the neutral post have the defaults', () => {
    const old = vol('v');
    delete (roleDataOf(old) as Record<string, unknown>)['fullpass'];
    expect(fullOf(postVolumeValues(old).values)).toEqual(FULL);
    expect(fullOf(NEUTRAL_POST_VALUES)).toEqual(FULL);
    expect(fullOf(postVolumeValues(vol('v')).values)).toEqual(FULL);
    expect(stepPostVolumeSync(createPostVolumeSync(), scene(old), r).set).toEqual([]);
  });

  it('a file of before is read as it is: no migration, no field added', () => {
    const old = scene(vol('v'));
    delete (roleDataOf(old.entities[0]!) as Record<string, unknown>)['fullpass'];
    const text = JSON.stringify({ kind: 'render-riff.scene', version: 2, scene: old });
    const p = parseSceneFile(text);
    expect(p).toMatchObject({ ok: true });
    if (!p.ok) return;
    expect(p.migratedFrom).toBeUndefined();
    expect(p.scene).toEqual(old);
  });

  it('validates the fields: a literal of the kind, an option, or the own {param}', () => {
    const problem = (fullpass: object) => {
      const v = validateScene(scene(vol('v', { fullpass })), r);
      return v.ok ? null : v.problem;
    };
    expect(problem({})).toBeNull();
    expect(problem({ enabled: true, mode: 'post', blend: 'add', scale: 0.5, p7: 0.25 })).toBeNull();
    expect(problem({ p0: { param: 'fullpass.p0' } })).toBeNull();
    expect(problem({ enabled: 1 })).toContain('fullpass.enabled');
    expect(problem({ mode: 'final' })).toContain('fullpass.mode must be one of scene, post');
    expect(problem({ blend: 'mix' })).toContain('fullpass.blend must be one of replace, add');
    expect(problem({ scale: '1' })).toContain('fullpass.scale');
    expect(problem({ p3: { param: 'fullpass.p4' } })).toContain('fullpass.p3');
  });
});

describe('migration v3 -> v4 (P401)', () => {
  it('the v3 default scene migrates exactly to the current default scene', () => {
    const m = migrateScene(defaultSceneV3());
    expect(m).toEqual({ ok: true, scene: defaultScene(), from: 3 });
  });

  it('the appended volume holds the last-good values (ill-typed ones fall back to defaults)', () => {
    const r1 = readScene(defaultSceneV3(), r, {
      postValues: {
        'bloom.intensity': 2.5,
        'tonemap.mode': 'neutral',
        'grade.recolor.dark': [0.1, 0.2, 0.3],
        'grade.lut.path': 'looks/warm.cube',
        'fullpass.mode': 'post',
        'fullpass.blend': 'aces', // an option of another field: the default
        'bloom.levels': 'many', // ill-typed: the default
        'lighting.ambient': 0.4, // not a post field: ignored
      },
    });
    expect(r1.ok && r1.migratedFrom).toBe(3);
    if (!r1.ok) return;
    const v = r1.scene.entities.find((e) => roleTypeOf(e) === POST_PROCESS_ACTOR)!;
    expect(v.id).toBe(DEFAULT_ENTITY_IDS.postProcess);
    const got = postVolumeValues(v);
    expect(got.values['bloom.intensity']).toBe(2.5);
    expect(got.values['tonemap.mode']).toBe('neutral');
    expect(got.values['grade.recolor.dark']).toEqual([0.1, 0.2, 0.3]);
    expect(got.values['bloom.levels']).toBe(7);
    expect(got.values['fullpass.mode']).toBe('post');
    expect(got.values['fullpass.blend']).toBe('replace');
    expect(got.lutPath).toBe('looks/warm.cube');
    expect(JSON.stringify(v)).not.toContain('lighting');
  });

  it('v1 and v2 scenes migrate through to the current version; a taken id is made unique; files read too', () => {
    const v2 = { version: 2, entities: [asV5Entity(empty(DEFAULT_ENTITY_IDS.postProcess))] };
    const m = migrateScene(v2, { postValues: { 'grade.blackout': 0.5 } });
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    const s = m.scene as Scene;
    expect(s.version).toBe(8);
    const v = s.entities.find((e) => roleTypeOf(e) === POST_PROCESS_ACTOR)!;
    expect(v.id).toBe(`${DEFAULT_ENTITY_IDS.postProcess}-2`);
    expect(postVolumeValues(v).values['grade.blackout']).toBe(0.5);
    const file = JSON.stringify({ kind: 'render-riff.scene', version: 2, scene: defaultSceneV3() });
    const p = parseSceneFile(file, { postValues: { 'bloom.enabled': false } });
    expect(p.ok && p.migratedFrom).toBe(3);
    if (p.ok)
      expect(
        postVolumeValues(p.scene.entities.find((e) => roleTypeOf(e) === POST_PROCESS_ACTOR)!)
          .values['bloom.enabled'],
      ).toBe(false);
  });

  it('the input is not changed', () => {
    const raw = defaultSceneV3();
    const before = JSON.stringify(raw);
    migrateScene(raw, { postValues: { 'bloom.intensity': 3 } });
    expect(JSON.stringify(raw)).toBe(before);
  });
});

describe('the winning volume (P401)', () => {
  it('the first enabled volume in hierarchy order wins; none = neutral', () => {
    // hierarchy order is depth-first: g's child c comes before the later root b
    const s = scene(vol('a', { enabled: false }), empty('g'), vol('b'), vol('c', {}, 'g'));
    expect(winningPostVolume(s, r)!.id).toBe('c');
    expect(winningPostVolume(scene(vol('a', { enabled: false }), empty('g')), r)).toBeNull();
    expect(postVolumeValues(null).values).toEqual(NEUTRAL_POST_VALUES);
    expect(NEUTRAL_POST_VALUES['bloom.enabled']).toBe(false);
    expect(NEUTRAL_POST_VALUES['tonemap.mode']).toBe('aces');
  });

  it('a registry without the type has no volume (Missing: not run)', () => {
    const bare = { actors: new Map(), components: new Map(), presets: [] };
    expect(winningPostVolume(scene(vol('a')), bare)).toBeNull();
  });
});

describe('live params vs the authored values (P401 param-ref rule)', () => {
  const intensity = (s: Scene, v: unknown): Scene =>
    applySceneOp(
      s,
      { op: 'set', id: 'v', path: rolePathOf('postProcess', 'bloom', 'intensity'), value: v },
      { registry: r },
    ).scene;

  it('the first scene pushes only what differs from the defaults', () => {
    const sync = createPostVolumeSync();
    expect(stepPostVolumeSync(sync, scene(vol('v')), r)).toEqual({ set: [], lut: null });
    const sync2 = createPostVolumeSync();
    const push = stepPostVolumeSync(
      sync2,
      scene(vol('v', { tonemap: { mode: 'none', exposure: 1 } })),
      r,
    );
    expect(push.set).toEqual([
      ['tonemap.mode', 'none'],
      ['tonemap.exposure', 1],
    ]);
  });

  it('an edit pushes only the edited field; an unrelated scene change pushes nothing', () => {
    const sync = createPostVolumeSync();
    let s = scene(vol('v'), empty('e'));
    stepPostVolumeSync(sync, s, r);
    s = intensity(s, 2.5);
    expect(stepPostVolumeSync(sync, s, r)).toEqual({ set: [['bloom.intensity', 2.5]], lut: null });
    // (a live MIDI move of bloom.intensity now stays until the next authored change)
    s = applySceneOp(
      s,
      { op: 'set', id: 'e', path: ['name'], value: 'renamed' },
      { registry: r },
    ).scene;
    expect(stepPostVolumeSync(sync, s, r).set).toEqual([]);
    s = intensity(s, 1); // undo-like: back to the default value
    expect(stepPostVolumeSync(sync, s, r).set).toEqual([['bloom.intensity', 1]]);
  });

  it('SB07: a script write to a nested field (the effective scene) is pushed; when the writer goes the authored value is pushed again', () => {
    const sync = createPostVolumeSync();
    const s = scene(vol('v'));
    stepPostVolumeSync(sync, s, r);
    const o = createOverrides();
    writeOverride(
      o,
      'w',
      s.entities[0]!,
      rolePathOf(s.entities[0]!, 'bloom', 'intensity'),
      7,
      undefined,
      r,
    );
    expect(stepPostVolumeSync(sync, effective(s, o.patch), r)).toEqual({
      set: [['bloom.intensity', 7]],
      lut: null,
    });
    dropOwnerOverrides(o, 'w');
    expect(stepPostVolumeSync(sync, effective(s, o.patch), r).set).toEqual([
      ['bloom.intensity', 1],
    ]);
  });

  it('RB02: a script write over a {param} field restores the live param when the writer goes', () => {
    const sync = createPostVolumeSync();
    const s = intensity(scene(vol('v')), { param: 'bloom.intensity' });
    let live = 2.5; // a MIDI move, say
    const opts = (effectiveScene: Scene) => ({
      authored: s,
      live: (id: string) => (id === 'bloom.intensity' ? live : undefined),
      scene: effectiveScene,
    });
    const step = (o: ReturnType<typeof opts>) => {
      const push = stepPostVolumeSync(sync, o.scene, r, { authored: o.authored, live: o.live });
      for (const [id, v] of push.set) if (id === 'bloom.intensity') live = v as number;
      return push;
    };
    expect(step(opts(s)).set).toEqual([]);
    const o = createOverrides();
    writeOverride(
      o,
      'w',
      s.entities[0]!,
      rolePathOf(s.entities[0]!, 'bloom', 'intensity'),
      7,
      undefined,
      r,
    );
    expect(step(opts(effective(s, o.patch))).set).toEqual([['bloom.intensity', 7]]);
    writeOverride(
      o,
      'w',
      s.entities[0]!,
      rolePathOf(s.entities[0]!, 'bloom', 'intensity'),
      8,
      undefined,
      r,
    );
    expect(step(opts(effective(s, o.patch))).set).toEqual([['bloom.intensity', 8]]);
    // Stop / Restart / destroy: the patch is gone: the value before the first write comes back
    dropOwnerOverrides(o, 'w');
    expect(step(opts(effective(s, o.patch))).set).toEqual([['bloom.intensity', 2.5]]);
    expect(live).toBe(2.5);
    // once: nothing more to restore
    expect(step(opts(effective(s, o.patch))).set).toEqual([]);
  });

  it('RB02: an authored edit to {param} still pushes nothing (P401), even with the reader given', () => {
    const sync = createPostVolumeSync();
    const lit = scene(vol('v'));
    const ref = intensity(lit, { param: 'bloom.intensity' });
    const live = () => 4;
    stepPostVolumeSync(sync, intensity(lit, 3), r, { authored: intensity(lit, 3), live });
    expect(stepPostVolumeSync(sync, ref, r, { authored: ref, live }).set).toEqual([]);
  });

  it('RB02: Keep after Stop (the authored field becomes the written literal) restores nothing', () => {
    const sync = createPostVolumeSync();
    const s = intensity(scene(vol('v')), { param: 'bloom.intensity' });
    const live = () => 2.5;
    stepPostVolumeSync(sync, s, r, { authored: s, live });
    const o = createOverrides();
    writeOverride(
      o,
      'w',
      s.entities[0]!,
      rolePathOf(s.entities[0]!, 'bloom', 'intensity'),
      7,
      undefined,
      r,
    );
    stepPostVolumeSync(sync, effective(s, o.patch), r, { authored: s, live });
    const kept = intensity(s, 7);
    expect(stepPostVolumeSync(sync, kept, r, { authored: kept, live }).set).toEqual([]);
    expect(sync.scriptSaved.size).toBe(0);
  });

  it('another winner (or none) pushes all its values and the LUT', () => {
    const sync = createPostVolumeSync();
    const s = scene(
      vol('v', { grade: { ...(postProcessData()['grade'] as object), blackout: 0.2 } }),
    );
    stepPostVolumeSync(sync, s, r);
    const none = stepPostVolumeSync(sync, scene(), r);
    expect(Object.fromEntries(none.set)).toEqual(NEUTRAL_POST_VALUES);
    expect(none.lut).toBe('');
    const back = stepPostVolumeSync(sync, s, r);
    expect(back.set.length).toBe(POST_PROCESS_FIELDS.length);
    expect(Object.fromEntries(back.set)['grade.blackout']).toBe(0.2);
  });

  it('a {param} field is never pushed (the live param is its value); back to a literal pushes it', () => {
    const sync = createPostVolumeSync();
    let s = scene(vol('v'));
    stepPostVolumeSync(sync, s, r);
    s = intensity(s, { param: 'bloom.intensity' });
    expect(stepPostVolumeSync(sync, s, r).set).toEqual([]);
    expect(postVolumeValues(s.entities[0]!).live).toEqual(['bloom.intensity']);
    s = intensity(s, 1);
    expect(stepPostVolumeSync(sync, s, r).set).toEqual([['bloom.intensity', 1]]);
  });

  it('a LUT path change loads it', () => {
    const sync = createPostVolumeSync();
    let s = scene(vol('v'));
    stepPostVolumeSync(sync, s, r);
    s = applySceneOp(
      s,
      {
        op: 'set',
        id: 'v',
        path: rolePathOf('postProcess', 'grade', 'lut', 'path'),
        value: 'a.cube',
      },
      { registry: r },
    ).scene;
    expect(stepPostVolumeSync(sync, s, r)).toEqual({ set: [], lut: 'a.cube' });
    expect(stepPostVolumeSync(sync, s, r).lut).toBeNull();
  });
});
