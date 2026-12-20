// V402: the Scene view's View Mode + Show Flags: setting parse / defaults, and the mapping from
// the settings to what the scene view runs (graph pass exclusions, post queue, the mode pass).
import { describe, expect, it } from 'vitest';
import {
  BUFFER_VIEW_MODES,
  DEFAULT_SCENE_SETTINGS,
  DEFAULT_SHOW_FLAGS,
  mergeSceneSettings,
  SHOW_FLAG_NAMES,
  VIEW_MODES,
  type SceneViewSettings,
} from '../../host/scene-settings';
import { LIGHTING_PASS, SDF_PASS } from '@render-riff/render-graph/standard';
import { MODE_PASS_INDEX, PARTICLE_PASSES, viewModePlan } from './view-mode';

const base = (patch: Partial<SceneViewSettings> = {}): SceneViewSettings =>
  mergeSceneSettings({ ...DEFAULT_SCENE_SETTINGS }, patch);

describe('view mode settings (V402)', () => {
  it('defaults: Lit with every Show Flag on', () => {
    expect(DEFAULT_SCENE_SETTINGS.viewMode).toBe('lit');
    expect(DEFAULT_SCENE_SETTINGS.flags).toEqual({
      bloom: true,
      shadows: true,
      lighting: true,
      sdf: true,
      particles: true,
    });
    expect(Object.keys(DEFAULT_SHOW_FLAGS)).toEqual([...SHOW_FLAG_NAMES]);
  });

  it('merge: an unknown mode / bad flag values are ignored, a partial flags patch keeps the rest', () => {
    const a = base({ viewMode: 'normal' });
    expect(a.viewMode).toBe('normal');
    expect(mergeSceneSettings(a, { viewMode: 'bogus' as never }).viewMode).toBe('normal');
    const b = mergeSceneSettings(a, { flags: { bloom: false } as never });
    expect(b.flags).toEqual({ ...DEFAULT_SHOW_FLAGS, bloom: false });
    const c = mergeSceneSettings(b, { flags: { shadows: 'no', extra: true } as never });
    expect(c.flags).toEqual(b.flags);
    // the default object is never mutated
    expect(DEFAULT_SCENE_SETTINGS.flags.bloom).toBe(true);
  });

  it('the buffer visualizations are the six G-buffer channels', () => {
    expect([...BUFFER_VIEW_MODES]).toEqual([
      'baseColor',
      'normal',
      'roughness',
      'metallic',
      'depth',
      'velocity',
    ]);
    for (const m of BUFFER_VIEW_MODES) expect(VIEW_MODES).toContain(m);
  });
});

describe('view mode plan (V402)', () => {
  it('Lit with all flags on costs nothing extra: no exclusion, post as set, no mode pass work', () => {
    const p = viewModePlan(base());
    expect(p.exclude).toEqual([]);
    expect(p.post).toBe(true);
    expect(p.bloom).toBe(true);
    expect(p.shadows).toBe(true);
    expect(p.modeIndex).toBe(MODE_PASS_INDEX.none);
    expect(viewModePlan(base({ post: false })).post).toBe(false);
  });

  it('Show Flags map to passes: lighting, sdf, particles, bloom (and shadows as a lighting input)', () => {
    const f = (k: string) => viewModePlan(base({ flags: { [k]: false } as never }));
    expect(f('lighting').exclude).toEqual([LIGHTING_PASS]);
    expect(f('sdf').exclude).toEqual([SDF_PASS]);
    expect([...f('particles').exclude].sort()).toEqual([...PARTICLE_PASSES].sort());
    expect(f('bloom').exclude).toEqual(['bloom']);
    expect(f('bloom').bloom).toBe(false);
    const sh = f('shadows');
    expect(sh.exclude).toEqual([]);
    expect(sh.shadows).toBe(false);
  });

  it('Unlit: albedo over the lit pixels, no lighting / shadows', () => {
    const p = viewModePlan(base({ viewMode: 'unlit' }));
    expect(p.exclude).toContain(LIGHTING_PASS);
    expect(p.modeIndex).toBe(MODE_PASS_INDEX.unlit);
    expect(p.post).toBe(true);
  });

  it('buffer visualizations bypass post and skip lighting; each has its own shader index', () => {
    const seen = new Set<number>();
    for (const m of BUFFER_VIEW_MODES) {
      const p = viewModePlan(base({ viewMode: m }));
      expect(p.post).toBe(false);
      expect(p.exclude).toContain(LIGHTING_PASS);
      // the G-buffer writers stay: SDF objects are not excluded
      expect(p.exclude).not.toContain(SDF_PASS);
      expect(p.modeIndex).toBeGreaterThan(MODE_PASS_INDEX.wireframe);
      seen.add(p.modeIndex);
    }
    expect(seen.size).toBe(BUFFER_VIEW_MODES.length);
  });

  it('Wireframe: no post, no lighting, the SDF raymarch is replaced by its proxy wire', () => {
    const p = viewModePlan(base({ viewMode: 'wireframe' }));
    expect(p.post).toBe(false);
    expect(p.exclude).toEqual(expect.arrayContaining([LIGHTING_PASS, SDF_PASS]));
    expect(p.modeIndex).toBe(MODE_PASS_INDEX.wireframe);
    expect(p.wireSdf).toBe(true);
    expect(
      viewModePlan(base({ viewMode: 'wireframe', flags: { sdf: false } as never })).wireSdf,
    ).toBe(false);
  });
});
