// P401: the Post Process Volume's inspector section (generated from the post param declarations)
// and the global Post Process shortcut that replaced the Post / Grade sections.
import { describe, expect, it } from 'vitest';
import { defaultScene, POST_PROCESS_ACTOR, POST_PROCESS_FIELDS } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { entitySectionSpecs } from './entity-sections';
import { getComponentSections } from './EntityRows';
import { filterSections, settingsSections, paramKey } from './inspector-model';
import { digits, POST_VOLUME_DECLS } from './PostProcessRows';
import { roleTypeOf } from '@render-riff/scene/src/test-builders';

describe('Post Process Volume inspector (P401)', () => {
  const volume = defaultScene().entities.find((e) => roleTypeOf(e) === POST_PROCESS_ACTOR)!;

  it('the section has Enabled, one row per field (declaration labels) and the LUT file', () => {
    const s = entitySectionSpecs(volume, getComponentSections(), appSceneRegistry).find(
      (x) => x.id === `entity-a-${POST_PROCESS_ACTOR}`,
    )!;
    expect(s.title).toBe('Post Process Volume');
    const keys = s.rows.map((r) => r.key);
    expect(keys[0]).toBe('postProcess-enabled');
    const fieldKeys = POST_PROCESS_FIELDS.map((f) => `post-${paramKey(f.id)}`);
    const lut = keys.indexOf('post-grade-lut-path');
    expect(keys.at(-1)).toBe('component-remove'); // V604: the primary can be removed
    const skip = ['postProcess-enabled', 'post-grade-lut-path', 'component-remove'];
    expect(keys.filter((k) => !skip.includes(k))).toEqual(fieldKeys);
    expect(keys[lut - 1]).toBe('post-grade-lut-strength');
    expect(POST_VOLUME_DECLS.map((d) => d.id)).toEqual(POST_PROCESS_FIELDS.map((f) => f.id));
    const intensity = s.rows.find((r) => r.key === 'post-bloom-intensity')!;
    expect(intensity.label).toBe('intensity');
  });

  it('FP1: the full pass is after the grade rows, named without a heading, and only here', () => {
    const s = entitySectionSpecs(volume, getComponentSections(), appSceneRegistry).find(
      (x) => x.id === `entity-a-${POST_PROCESS_ACTOR}`,
    )!;
    const keys = s.rows.map((x) => x.key);
    const at = keys.indexOf('post-fullpass-enabled');
    expect(keys[at - 1]).toBe('post-grade-user3');
    const rows = s.rows.filter((x) => x.key.startsWith('post-fullpass-'));
    expect(rows).toHaveLength(12);
    for (const x of rows) expect(x.label, x.key).toMatch(/^full pass/);
    const r = filterSections([s, ...settingsSections()], 'fullpass.scale');
    expect(r.map((x) => x.id)).toEqual([`entity-a-${POST_PROCESS_ACTOR}`, 'post-volume']);
    expect(settingsSections().map((x) => x.id)).not.toContain('fullpass');
  });

  it('a value shows as many decimals as its step needs', () => {
    const digitsOf = (id: string) => digits(POST_VOLUME_DECLS.find((d) => d.id === id)!.decl);
    expect(digitsOf('fullpass.scale')).toBe(2); // steps of 0.25
    expect(digitsOf('fullpass.p0')).toBe(3);
    expect(digitsOf('bloom.levels')).toBe(0);
  });

  it('a search for a moved field finds the volume section and the global shortcut', () => {
    const s = entitySectionSpecs(volume, getComponentSections(), appSceneRegistry);
    const r = filterSections([...s, ...settingsSections()], 'bloom.intensity');
    expect(r.map((x) => x.id)).toEqual([`entity-a-${POST_PROCESS_ACTOR}`, 'post-volume']);
    expect(settingsSections().map((x) => x.id)).not.toContain('post');
    expect(settingsSections().map((x) => x.id)).not.toContain('grade');
  });
});
