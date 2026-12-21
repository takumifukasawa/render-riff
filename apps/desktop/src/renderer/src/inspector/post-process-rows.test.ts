// P401: the Post Process Volume's inspector section (generated from the post param declarations)
// and the global Post Process shortcut that replaced the Post / Grade sections.
import { describe, expect, it } from 'vitest';
import { defaultScene, POST_PROCESS_ACTOR, POST_PROCESS_FIELDS } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { entitySectionSpecs } from './entity-sections';
import { getComponentSections } from './EntityRows';
import { filterSections, settingsSections, paramKey } from './inspector-model';
import { POST_VOLUME_DECLS } from './PostProcessRows';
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

  it('a search for a moved field finds the volume section and the global shortcut', () => {
    const s = entitySectionSpecs(volume, getComponentSections(), appSceneRegistry);
    const r = filterSections([...s, ...settingsSections()], 'bloom.intensity');
    expect(r.map((x) => x.id)).toEqual([`entity-a-${POST_PROCESS_ACTOR}`, 'post-volume']);
    expect(settingsSections().map((x) => x.id)).not.toContain('post');
    expect(settingsSections().map((x) => x.id)).not.toContain('grade');
  });
});
