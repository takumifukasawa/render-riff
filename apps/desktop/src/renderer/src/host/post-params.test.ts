import { describe, expect, it } from 'vitest';
import { ParamRegistry } from '@render-riff/params';
import {
  DEFAULT_BLOOM_SETTINGS,
  DEFAULT_TONEMAP_SETTINGS,
} from '@render-riff/render-graph/standard';
import { createPostParams, fixedPostSettings, postSettings } from './post-params';

describe('post params (T407)', () => {
  it('global ids bloom.* / tonemap.*, defaults = the standard pass defaults', () => {
    const p = createPostParams();
    expect(p.values()).toEqual({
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
    const r = new ParamRegistry();
    for (const set of p.sets) r.register(set);
    for (const id of ['bloom.intensity', 'bloom.spread', 'bloom.threshold', 'tonemap.exposure']) {
      const x = r.resolve(id)!;
      expect(x.decl.midi, id).toBe(true);
    }
    r.resolve('bloom.spread')!.set.setNormalized('spread', 1);
    expect(postSettings(p).bloom().spread).toBe(1);
  });

  it('fixedPostSettings overrides the defaults', () => {
    const s = fixedPostSettings({ enabled: false }, { mode: 'none', exposure: -3 });
    expect(s.bloom()).toEqual({ ...DEFAULT_BLOOM_SETTINGS, enabled: false });
    expect(s.tonemap()).toEqual({ mode: 'none', exposure: -3 });
  });
});
