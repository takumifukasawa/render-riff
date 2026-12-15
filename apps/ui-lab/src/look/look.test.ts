// UL1d: the Look bar's model (presets, URL hash, CSS variables).
import { describe, expect, it } from 'vitest';
import {
  LOOK_PRESETS,
  findPreset,
  lookCssVars,
  lookFromHash,
  lookToHash,
  DEFAULT_LOOK,
  type Look,
} from './look';

describe('look model', () => {
  it("the default is today's next look", () => {
    expect(DEFAULT_LOOK).toEqual({
      font: 'inter',
      size: 12,
      weight: 500,
      height: 24,
      pad: 8,
      radius: 4,
      accent: 'blue',
      muted: false,
    });
    expect(findPreset(DEFAULT_LOOK)?.name).toBe('Current next');
  });

  it('has the five presets with the requested values', () => {
    const byName = Object.fromEntries(LOOK_PRESETS.map((p) => [p.name, p.look]));
    expect(byName['Tweeq']).toEqual({
      font: 'system',
      size: 12,
      weight: 400,
      height: 24,
      pad: 9,
      radius: 4,
    });
    expect(byName['Blender-like']).toEqual({
      font: 'inter',
      size: 11,
      weight: 400,
      height: 20,
      pad: 6,
      radius: 3,
    });
    expect(byName['Dense tool']).toEqual({
      font: 'plex',
      size: 11,
      weight: 400,
      height: 20,
      pad: 6,
      radius: 2,
    });
    expect(byName['UE-like']).toEqual({
      font: 'roboto',
      size: 11,
      weight: 400,
      height: 22,
      pad: 8,
      radius: 2,
    });
  });

  it('round-trips through the URL hash', () => {
    for (const p of LOOK_PRESETS) {
      const look = { ...DEFAULT_LOOK, ...p.look };
      expect(lookFromHash(lookToHash(look))).toEqual(look);
    }
    expect(lookToHash(DEFAULT_LOOK)).toBe(
      '#font=inter&size=12&weight=500&h=24&pad=8&radius=4&accent=blue&muted=0',
    );
    const rose = { ...DEFAULT_LOOK, accent: 'rose', muted: true } as const;
    expect(lookFromHash(lookToHash(rose))).toEqual(rose);
  });

  it('a preset matches by shape only: the accent does not make the look "Custom" (UL1e)', () => {
    const mono: Look = { ...DEFAULT_LOOK, accent: 'mono', muted: true };
    expect(findPreset(mono)?.name).toBe('Current next');
  });

  it('ignores unknown or missing hash values (an anchor such as #compare keeps the default)', () => {
    expect(lookFromHash('#compare')).toEqual(DEFAULT_LOOK);
    expect(lookFromHash('#font=comic&size=99&h=20&accent=pink')).toEqual({
      ...DEFAULT_LOOK,
      height: 20,
    });
  });

  it('turns a look into the --lab-* variables', () => {
    const vars = lookCssVars({
      ...DEFAULT_LOOK,
      ...LOOK_PRESETS.find((p) => p.name === 'Dense tool')!.look,
    });
    expect(vars['--lab-h']).toBe('20px');
    expect(vars['--lab-font-size']).toBe('11px');
    expect(vars['--lab-weight']).toBe('400');
    expect(vars['--lab-pad']).toBe('6px');
    expect(vars['--lab-radius']).toBe('2px');
    expect(vars['--lab-font']).toContain("'IBM Plex Sans'");
    expect(vars['--lab-optical-y']).toMatch(/^\d+(\.\d+)?px$/);
    expect(vars['--lab-accent']).toBe('#0090ff');
  });
});
