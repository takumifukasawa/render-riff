import { describe, expect, it } from 'vitest';
import {
  setParamNormalized,
  createParamRegistry,
  registerParamSet,
  resolveParam,
} from '@render-riff/params';
import {
  DEFAULT_BLOOM_SETTINGS,
  DEFAULT_FULL_PASS_SETTINGS,
  DEFAULT_GRADE_SETTINGS,
  DEFAULT_TONEMAP_SETTINGS,
  TONEMAP_MODES,
} from '@render-riff/render-graph/standard';
import {
  NEUTRAL_POST_VALUES,
  POST_PROCESS_FIELDS,
  POST_TONEMAP_MODES,
  postFieldDef,
} from '@render-riff/scene';
import {
  AA_PARAMS,
  BLOOM_PARAMS,
  FULL_PASS_PARAM_DECLS,
  GRADE_PARAMS,
  TONEMAP_PARAMS,
  createPostParams,
  fixedPostSettings,
  fxaaOn,
  postSettings,
  viewBloomPostSettings,
} from './post-params';

describe('post params (T407)', () => {
  it('global ids bloom.* / tonemap.*, defaults = the standard pass defaults', () => {
    const p = createPostParams();
    const v = p.values();
    expect(
      Object.fromEntries(Object.entries(v).filter(([k]) => /^(bloom|tonemap)\./.test(k))),
    ).toEqual({
      'bloom.enabled': true,
      'bloom.threshold': 1,
      'bloom.knee': 0.5,
      'bloom.intensity': 1,
      'bloom.spread': 0.7,
      'bloom.tint': [1, 1, 1],
      'bloom.levels': 7,
      'tonemap.mode': 'aces',
      'tonemap.exposure': 0,
    });
    const s = postSettings(p);
    expect(s.bloom()).toEqual(DEFAULT_BLOOM_SETTINGS);
    expect(s.tonemap()).toEqual(DEFAULT_TONEMAP_SETTINGS);
  });

  it('LiMixer URP values are reachable (threshold 1, intensity 2, scatter 0.8, 7 iterations, ACES)', () => {
    const p = createPostParams();
    for (const [id, v] of [
      ['bloom.threshold', 1],
      ['bloom.intensity', 2],
      ['bloom.spread', 0.8],
      ['bloom.levels', 7],
      ['tonemap.mode', 'aces'],
    ] as const)
      expect(p.set(id, v)).toBe(true);
    const s = postSettings(p);
    expect(s.bloom()).toMatchObject({ threshold: 1, intensity: 2, spread: 0.8, levels: 7 });
  });

  it('set() routes by id, clamps to the range, rejects other ids; settings follow live', () => {
    const p = createPostParams();
    const s = postSettings(p);
    expect(p.set('vfx.pointcloud.throttle', 1)).toBe(false);
    p.set('bloom.intensity', 50);
    expect(s.bloom().intensity).toBe(10);
    p.set('tonemap.mode', 'neutral');
    p.set('bloom.enabled', false);
    expect(s.tonemap().mode).toBe('neutral');
    expect(s.bloom().enabled).toBe(false);
    expect(() => p.set('tonemap.mode', 'filmic')).toThrow();
    p.reset();
    expect(s.tonemap().mode).toBe('aces');
  });

  it('scalars are MIDI-bindable from another registry (the stage-3 view registers the sets)', () => {
    const p = createPostParams();
    const r = createParamRegistry();
    for (const set of p.sets) registerParamSet(r, set);
    for (const id of ['bloom.intensity', 'bloom.spread', 'bloom.threshold', 'tonemap.exposure']) {
      const x = resolveParam(r, id)!;
      expect(x.decl.midi, id).toBe(true);
    }
    setParamNormalized(resolveParam(r, 'bloom.spread')!.set, 'spread', 1);
    expect(postSettings(p).bloom().spread).toBe(1);
  });

  it('fixedPostSettings overrides the defaults', () => {
    const s = fixedPostSettings({ enabled: false }, { mode: 'none', exposure: -3 });
    expect(s.bloom()).toEqual({ ...DEFAULT_BLOOM_SETTINGS, enabled: false });
    expect(s.tonemap()).toEqual({ mode: 'none', exposure: -3 });
  });

  it('grade + full pass params (T409): ids, defaults = the settings defaults, MIDI-bindable', () => {
    const p = createPostParams();
    const v = p.values();
    expect(v['grade.recolor.enabled']).toBe(false);
    expect(v['grade.blackout']).toBe(0);
    expect(v['grade.vignette.intensity']).toBe(0);
    expect(v['grade.ca.amount']).toBe(0);
    expect(v['grade.lut.strength']).toBe(0);
    expect(v['grade.user0']).toBe(0);
    expect(v['fullpass.enabled']).toBe(false);
    expect(v['fullpass.mode']).toBe('scene');
    expect(v['fullpass.blend']).toBe('replace');
    expect(v['fullpass.scale']).toBe(1);
    expect(v['fullpass.p7']).toBe(0);
    const s = postSettings(p);
    expect(s.grade!()).toEqual(DEFAULT_GRADE_SETTINGS);
    expect(s.fullPass!()).toEqual(DEFAULT_FULL_PASS_SETTINGS);
    for (const [id, val] of [
      ['grade.blackout', 0.5],
      ['grade.vignette.intensity', 0.3],
      ['grade.ca.amount', 0.02],
      ['grade.lut.strength', 0.8],
      ['grade.user2', 0.7],
      ['grade.recolor.enabled', true],
      ['fullpass.enabled', true],
      ['fullpass.mode', 'post'],
      ['fullpass.blend', 'add'],
      ['fullpass.scale', 0.5],
      ['fullpass.p3', 0.25],
    ] as const)
      expect(p.set(id, val)).toBe(true);
    expect(s.grade!()).toMatchObject({
      blackout: 0.5,
      vignette: { intensity: 0.3 },
      ca: { amount: 0.02 },
      lutStrength: 0.8,
      user: [0, 0, 0.7, 0],
      recolor: { enabled: true },
    });
    expect(s.fullPass!()).toMatchObject({ enabled: true, mode: 'post', blend: 'add', scale: 0.5 });
    expect(s.fullPass!().params[3]).toBe(0.25);
    // every scalar a performer would map is MIDI-bindable
    for (const id of ['grade.blackout', 'grade.ca.amount', 'fullpass.p0', 'grade.lut.strength'])
      expect(resolveParam(p.registry, id)!.decl.midi).toBe(true);
    p.reset();
    expect(s.grade!()).toEqual(DEFAULT_GRADE_SETTINGS);
  });
});

describe('per-view bloom (V402)', () => {
  it('a view with the bloom flag off gets enabled: false; the others and the rest are unchanged', () => {
    const p = createPostParams();
    const src = viewBloomPostSettings(postSettings(p), (view) => view !== 'scene');
    expect(src.bloomFor!('game').enabled).toBe(true);
    const off = src.bloomFor!('scene');
    expect(off.enabled).toBe(false);
    expect(off.intensity).toBe(src.bloom().intensity);
    expect(src.tonemap()).toEqual(DEFAULT_TONEMAP_SETTINGS);
    // the global bloom.enabled param off stays off for every view
    setParamNormalized(p.bloom, 'enabled', 0);
    expect(src.bloomFor!('game').enabled).toBe(false);
  });
});

describe('Post Process Volume fields = the post param declarations (P401)', () => {
  it('every host post param is a volume field with the same kind, default, options', () => {
    const decls = [
      ...BLOOM_PARAMS.params.map((d) => [`bloom.${d.id}`, d] as const),
      ...TONEMAP_PARAMS.params.map((d) => [`tonemap.${d.id}`, d] as const),
      ...GRADE_PARAMS.params.map((d) => [`grade.${d.id}`, d] as const),
      ...FULL_PASS_PARAM_DECLS.params.map((d) => [`fullpass.${d.id}`, d] as const),
      ...AA_PARAMS.params.map((d) => [`aa.${d.id}`, d] as const),
    ];
    expect(POST_PROCESS_FIELDS.map((f) => f.id)).toEqual(decls.map(([id]) => id));
    for (const [id, d] of decls) {
      const f = postFieldDef(id)!;
      expect(f.kind, id).toBe(d.type);
      expect(f.default, id).toEqual(d.default);
      if (d.type === 'enum') expect(f.options, id).toEqual(d.options);
    }
    expect([...POST_TONEMAP_MODES]).toEqual([...TONEMAP_MODES]);
    // the neutral post (no volume) is the declared defaults with the bloom off
    const p = createPostParams();
    const defaults = p.values();
    for (const [id, v] of Object.entries(NEUTRAL_POST_VALUES))
      expect(v, id).toEqual(id === 'bloom.enabled' ? false : defaults[id]);
  });

  it('T420: aa.fxaa is a bool volume field, off by default and in the neutral post', () => {
    expect(postFieldDef('aa.fxaa')).toMatchObject({ kind: 'bool', default: false });
    expect(NEUTRAL_POST_VALUES['aa.fxaa']).toBe(false);
    const p = createPostParams();
    expect(p.values()['aa.fxaa']).toBe(false);
    expect(fxaaOn(p)).toBe(false);
    expect(postSettings(p).aa!()).toEqual({ fxaa: false });
    expect(p.set('aa.fxaa', true)).toBe(true);
    expect(fxaaOn(p)).toBe(true);
    expect(postSettings(p).aa!().fxaa).toBe(true);
    expect(() => p.set('aa.fxaa', 0.5)).toThrow();
    p.reset();
    expect(fxaaOn(p)).toBe(false);
  });
});
