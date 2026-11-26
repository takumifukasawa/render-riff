import { describe, expect, it } from 'vitest';
import { runExample } from './basic';

describe('params example', () => {
  it('runs: knob -> intensity, preset re-applied after reset', () => {
    const lines: string[] = [];
    const s = runExample((l) => lines.push(l));
    expect(s.get('intensity')).toBe(2);
    expect(lines[0]).toBe('changed intensity: 0.8 -> 2');
    expect(lines.some((l) => l.startsWith('presets: {"schema":"render-riff.params-presets"'))).toBe(
      true,
    );
  });
});
