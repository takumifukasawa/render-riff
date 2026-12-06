import { describe, expect, it } from 'vitest';
import { scriptFieldsOf, transformDrivenIds } from './script-overrides';

describe('script overrides (editor side, SA04)', () => {
  const e = {
    entities: [
      { id: 'a', fields: ['transform.t'] },
      { id: 'b', fields: ['actor.data.color'] },
    ],
  };
  it('lists the transform-driven entities (memoized per event)', () => {
    expect(transformDrivenIds(e)).toEqual(['a']);
    expect(transformDrivenIds(e)).toBe(transformDrivenIds(e));
    expect(transformDrivenIds(null)).toEqual([]);
  });
  it('gives the fields of one entity', () => {
    expect(scriptFieldsOf(e, 'b')).toEqual(['actor.data.color']);
    expect(scriptFieldsOf(e, 'x')).toEqual([]);
    expect(scriptFieldsOf(null, 'a')).toEqual([]);
  });
});
