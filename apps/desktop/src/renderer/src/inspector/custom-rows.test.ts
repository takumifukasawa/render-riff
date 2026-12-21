import { describe, expect, it } from 'vitest';
import { CUSTOM_ROWS } from './Inspector';
import { midiSections, settingsSections } from './inspector-model';

describe('inspector custom rows', () => {
  it('every non-param row the model names has a renderer, and no renderer is unused', () => {
    const keys = [...settingsSections(), ...midiSections()]
      .flatMap((s) => s.rows)
      .filter((r) => r.kind === 'custom')
      .map((r) => r.key);
    expect(keys.filter((k) => !(k in CUSTOM_ROWS))).toEqual([]);
    expect(Object.keys(CUSTOM_ROWS).filter((k) => !keys.includes(k))).toEqual([]);
  });
});
