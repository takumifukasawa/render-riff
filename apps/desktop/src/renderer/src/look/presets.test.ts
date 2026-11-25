// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  PRESETS,
  applyPreset,
  loadPresetId,
  presetToCssVars,
  savePresetId,
  type Preset,
} from './presets';

describe('presets', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('style');
    localStorage.clear();
  });

  it('has at least 3 presets with unique ids, including a hidden one', () => {
    expect(PRESETS.length).toBeGreaterThanOrEqual(3);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    const hidden = PRESETS.find((p) => p.id === 'hidden');
    expect(presetToCssVars(hidden as Preset)['--vj-editor-opacity']).toBe('0');
  });

  it('presetToCssVars is pure and only emits --vj-* names', () => {
    for (const p of PRESETS) {
      const vars = presetToCssVars(p);
      expect(Object.keys(vars).length).toBeGreaterThan(0);
      for (const k of Object.keys(vars)) expect(k).toMatch(/^--vj-/);
      expect(presetToCssVars(p)).toEqual(vars);
    }
  });

  it('applyPreset writes the vars onto documentElement style', () => {
    const dense = PRESETS.find((p) => p.id === 'dense') as Preset;
    applyPreset(document.documentElement, dense);
    for (const [k, v] of Object.entries(presetToCssVars(dense))) {
      expect(document.documentElement.style.getPropertyValue(k)).toBe(v);
    }
    const clear = PRESETS.find((p) => p.id === 'clear') as Preset;
    applyPreset(document.documentElement, clear);
    expect(document.documentElement.style.getPropertyValue('--vj-font-size')).toBe(
      presetToCssVars(clear)['--vj-font-size'],
    );
  });

  it('persists the last preset id and ignores unknown ids', () => {
    expect(loadPresetId()).toBe(PRESETS[0]?.id);
    savePresetId('dense');
    expect(loadPresetId()).toBe('dense');
    localStorage.setItem('vj.preset', 'nope');
    expect(loadPresetId()).toBe(PRESETS[0]?.id);
  });
});
