// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_LOOK, lookToVars, sanitizeLook } from '../../../shared/project-look';
import {
  PRESETS,
  START_PRESETS,
  applyLook,
  applyPreset,
  lookToCssVars,
  presetToCssVars,
  type Preset,
} from './presets';

describe('presets (starting points and show cues)', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('style');
  });

  it('has Clear / Dense / Glow / Hidden with unique ids; Dense is the project default', () => {
    expect(PRESETS.map((p) => p.id)).toEqual(['clear', 'dense', 'glow', 'hidden']);
    expect(PRESETS.find((p) => p.id === 'dense')?.look).toEqual(DEFAULT_LOOK);
    const hidden = PRESETS.find((p) => p.id === 'hidden') as Preset;
    expect(presetToCssVars(hidden)['--vj-editor-opacity']).toBe('0');
  });

  it('"Start from" offers Clear / Dense / Glow (Hidden is a cue only)', () => {
    expect(START_PRESETS.map((p) => p.id)).toEqual(['clear', 'dense', 'glow']);
  });

  it('every preset is a valid look (it survives the project.json sanitiser unchanged)', () => {
    for (const p of PRESETS) expect(sanitizeLook(p.look)).toEqual(p.look);
  });

  it('keeps the values the old presets had (CSS)', () => {
    const v = (id: string) => presetToCssVars(PRESETS.find((p) => p.id === id) as Preset);
    expect(v('clear')).toMatchObject({
      '--vj-font-size': '16px',
      '--vj-line-height': '1.5',
      '--vj-line-bg': 'rgb(0 0 0 / 0.55)',
      '--vj-text-shadow': 'none',
    });
    expect(v('glow')).toMatchObject({
      '--vj-fg': '#d6fff0',
      '--vj-font-size': '20px',
      '--vj-line-bg': 'rgb(0 0 0 / 0.25)',
      '--vj-text-shadow': '0 0 6px rgb(0 255 180 / 0.8), 0 0 1px #000',
    });
  });

  it('css vars are pure and only --vj-* names', () => {
    for (const p of PRESETS) {
      const vars = presetToCssVars(p);
      for (const k of Object.keys(vars)) expect(k).toMatch(/^--vj-/);
      expect(presetToCssVars(p)).toEqual(vars);
    }
    expect(lookToCssVars(DEFAULT_LOOK)['--vj-font-size']).toBe(
      lookToVars(DEFAULT_LOOK)['font-size'],
    );
  });

  it('applyPreset / applyLook write the vars onto the root style', () => {
    const glow = PRESETS.find((p) => p.id === 'glow') as Preset;
    applyPreset(document.documentElement, glow);
    for (const [k, v] of Object.entries(presetToCssVars(glow)))
      expect(document.documentElement.style.getPropertyValue(k)).toBe(v);
    applyLook(document.documentElement, { ...DEFAULT_LOOK, fontSize: 33 });
    expect(document.documentElement.style.getPropertyValue('--vj-font-size')).toBe('33px');
  });
});
