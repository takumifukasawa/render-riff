import { describe, expect, it } from 'vitest';
import { API_METHODS, methodTable } from './methods';

describe('timeline methods in the catalogue (TL10)', () => {
  const table = methodTable(API_METHODS);
  it('lists the eight methods, all answered by the output', () => {
    for (const n of ['state', 'get', 'list', 'seek', 'play', 'pause', 'stop', 'preview']) {
      expect(table.get(`timeline.${n}`)?.target).toBe('output');
    }
  });
  it('seek takes exactly one of tick / frame / seconds (TL17: plus an optional director)', () => {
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
    ]);
    expect(p['additionalProperties']).toBe(false);
  });
});
