import { describe, expect, it } from 'vitest';
import { API_METHODS, methodTable } from './methods';

describe('timeline methods in the catalogue (TL10)', () => {
  const table = methodTable(API_METHODS);
  it('lists the transport on the output, list / get / apply / create on the editor (TB3, TB5)', () => {
    for (const n of ['state', 'seek', 'play', 'pause', 'stop', 'preview']) {
      expect(table.get(`timeline.${n}`)?.target).toBe('output');
    }
    for (const n of ['get', 'list', 'apply', 'create'])
      expect(table.get(`timeline.${n}`)?.target).toBe('editor');
  });
  it('seek takes exactly one of tick / frame / seconds (TL17: plus an optional director; CA4: scrub)', () => {
    const p = table.get('timeline.seek')!.params as Record<string, unknown>;
    expect(p['oneOf']).toEqual([
      { required: ['tick'] },
      { required: ['frame'] },
      { required: ['seconds'] },
    ]);
    expect(Object.keys(p['properties'] as object)).toEqual([
      'tick',
      'frame',
      'seconds',
      'director',
      'scrub',
    ]);
    expect(p['additionalProperties']).toBe(false);
  });
});
