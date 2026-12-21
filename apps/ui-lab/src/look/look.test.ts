// UL1d: the Look bar's model (presets, URL hash, CSS variables).
import { describe, expect, it } from 'vitest';
import {
  LOOK_FONTS,
  LOOK_OPTIONS,
  LOOK_PRESETS,
  applyPreset,
  findPreset,
  OPTICAL_Y,
  opticalY,
  lookCssVars,
  lookFromHash,
  lookToHash,
  DEFAULT_LOOK,
  type Look,
} from './look';

describe('look model', () => {
  it("the default is the look chosen on 2026-12-15, the desktop app's (2026-12-21)", () => {
    expect(DEFAULT_LOOK).toEqual({
      font: 'geist',
      size: 11,
      weight: 400,
      height: 18,
      pad: 8,
      radius: 3,
      tone: 'next',
      style: 'soft',
      accent: 'vernia',
      muted: false,
    });
    expect(findPreset(DEFAULT_LOOK)?.name).toBe('Chosen 2026-12-15');
  });

  it('has the five presets with the requested values', () => {
    const byName = Object.fromEntries(
      LOOK_PRESETS.map((p) => {
        const { tone, style, ...rest } = p.look;
        // UL1d's presets keep today's greys and the soft On style
        if (!p.accent) {
          expect(tone).toBe('next');
          expect(style).toBe('soft');
        }
        return [p.name, rest];
      }),
    );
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

  it('UL1g: C4D-like, Ableton-like and Ableton x Blender set the shape, greys and accent', () => {
    const byName = Object.fromEntries(LOOK_PRESETS.map((p) => [p.name, p]));
    expect(byName['C4D-like']).toEqual({
      name: 'C4D-like',
      look: {
        font: 'system',
        size: 11,
        weight: 400,
        height: 18,
        pad: 6,
        radius: 3,
        tone: 'c4d',
        style: 'soft',
      },
      accent: 'blue',
    });
    expect(byName['Ableton-like']).toEqual({
      name: 'Ableton-like',
      look: {
        font: 'intertight',
        size: 11,
        weight: 400,
        height: 16,
        pad: 4,
        radius: 0,
        tone: 'live',
        style: 'flat',
      },
      accent: 'orange',
    });
    // Ableton's flat, square, small look with Blender's Inter
    expect(byName['Ableton x Blender']!.look).toEqual({
      ...byName['Ableton-like']!.look,
      font: 'inter',
    });
    expect(byName['Ableton x Blender']!.accent).toBe('orange');
  });

  it('applying a preset sets its accent when it has one, and keeps the user accent otherwise', () => {
    const rose: Look = { ...DEFAULT_LOOK, accent: 'rose', muted: true };
    const live = LOOK_PRESETS.find((p) => p.name === 'Ableton-like')!;
    expect(applyPreset(rose, live)).toEqual({ ...rose, ...live.look, accent: 'orange' });
    const blender = LOOK_PRESETS.find((p) => p.name === 'Blender-like')!;
    expect(applyPreset(rose, blender)).toEqual({ ...rose, ...blender.look });
    // a preset with an accent is only "the preset" while that accent is on
    expect(findPreset(applyPreset(rose, live))?.name).toBe('Ableton-like');
    expect(findPreset({ ...applyPreset(rose, live), accent: 'teal' })).toBeUndefined();
  });

  it('round-trips through the URL hash', () => {
    for (const p of LOOK_PRESETS) {
      const look = applyPreset(DEFAULT_LOOK, p);
      expect(lookFromHash(lookToHash(look))).toEqual(look);
    }
    expect(lookToHash(DEFAULT_LOOK)).toBe(
      '#font=geist&size=11&weight=400&h=18&pad=8&radius=3&tone=next&style=soft&accent=vernia&muted=0',
    );
    const rose = { ...DEFAULT_LOOK, accent: 'rose', muted: true } as const;
    expect(lookFromHash(lookToHash(rose))).toEqual(rose);
  });

  it('a preset matches by shape only: the accent does not make the look "Custom" (UL1e)', () => {
    const earlier = LOOK_PRESETS.find((p) => p.name === 'Earlier next (24 px)')!;
    const mono: Look = { ...applyPreset(DEFAULT_LOOK, earlier), accent: 'mono', muted: true };
    expect(findPreset(mono)?.name).toBe('Earlier next (24 px)');
  });

  it('ignores unknown or missing hash values (an anchor such as #compare keeps the default)', () => {
    expect(lookFromHash('#compare')).toEqual(DEFAULT_LOOK);
    expect(lookFromHash('#font=comic&size=99&h=20&accent=pink&tone=grey&style=puffy')).toEqual({
      ...DEFAULT_LOOK,
      height: 20,
    });
    // UL1d's hashes (no tone / style) still read
    expect(
      lookFromHash('#font=plex&size=11&weight=400&h=20&pad=6&radius=2&accent=teal&muted=1'),
    ).toEqual({
      ...DEFAULT_LOOK,
      font: 'plex',
      size: 11,
      weight: 400,
      height: 20,
      pad: 6,
      radius: 2,
      accent: 'teal',
      muted: true,
    });
  });

  it('turns a look into the theme variables and the lab variables (K1)', () => {
    const vars = lookCssVars({
      ...DEFAULT_LOOK,
      accent: 'blue',
      ...LOOK_PRESETS.find((p) => p.name === 'Dense tool')!.look,
    });
    expect(vars['--vn-control-height']).toBe('20px');
    expect(vars['--vn-font-size']).toBe('11px');
    expect(vars['--vn-font-weight']).toBe('400');
    expect(vars['--vn-padding']).toBe('6px');
    expect(vars['--vn-radius']).toBe('2px');
    expect(vars['--vn-font']).toContain("'IBM Plex Sans'");
    expect(vars['--lab-optical-y']).toMatch(/^\d+(\.\d+)?px$/);
    expect(vars['--vn-accent']).toBe('#0090ff');
    expect(vars['--vn-panel']).toBe('#111113');
    expect(vars['--lab-flat']).toBe('0');
    expect(vars['--lab-popup-concentric']).toBe('1');
  });

  it('UL1g: the Ableton-like look writes its greys, the flat On style and square popups', () => {
    const live = LOOK_PRESETS.find((p) => p.name === 'Ableton-like')!;
    const vars = lookCssVars(applyPreset(DEFAULT_LOOK, live));
    expect(vars['--vn-control-height']).toBe('16px');
    expect(vars['--vn-radius']).toBe('0px');
    expect(vars['--lab-flat']).toBe('1');
    expect(vars['--lab-popup-concentric']).toBe('0');
    expect(vars['--vn-panel']).toBe('#282828');
    expect(vars['--vn-input']).toBe('#181818');
    expect(vars['--vn-font']).toContain("'Inter Tight'");
    expect(vars['--vn-accent']).toBe('#ff9a2e');
    // the accent shades are measured against this look's field, not the next one
    expect(vars['--vn-accent-soft']).not.toBe(
      lookCssVars({ ...DEFAULT_LOOK, accent: 'orange' })['--vn-accent-soft'],
    );
  });

  it("the Chosen 2026-12-15 look writes the agreed values, with vernia-ui's default accent (2026-12-20)", () => {
    const chosen = LOOK_PRESETS.find((p) => p.name === 'Chosen 2026-12-15')!;
    const vars = lookCssVars(applyPreset(DEFAULT_LOOK, chosen));
    expect(vars).toMatchObject({
      '--vn-font-size': '11px',
      '--vn-font-weight': '400',
      '--vn-control-height': '18px',
      '--vn-padding': '8px',
      '--vn-radius': '3px',
      '--vn-panel': '#111113',
      '--vn-input': '#212225',
      '--vn-input-hover': '#272a2d',
      '--vn-control': '#2e3135',
      '--vn-control-hover': '#363a3f',
      '--vn-accent': '#fa934e',
      '--vn-accent-fg': '#111113',
      '--vn-accent-soft': '#562c0d',
      '--vn-accent-soft-active': '#683c1f',
      '--vn-accent-line': '#e7a37a',
      '--vn-error': '#ff6369',
      '--vn-warning': '#dfa800', // the default warning: vernia-ui's orange is over 30° from it, so it is not shifted
      '--vn-success': '#2ec27e',
      '--vn-invalid': '#ff6369',
      '--lab-optical-y': '2px',
      '--lab-flat': '0',
      '--lab-popup-concentric': '1',
    });
    // a muted rose: the error colour turns away from the accent (UL1e)
    const rose = lookCssVars({ ...DEFAULT_LOOK, accent: 'rose', muted: true });
    expect(rose['--vn-accent']).toBe('#a76c74');
    expect(rose['--vn-accent-soft']).toBe('#4a3033');
    expect(rose['--vn-accent-line']).toBe('#d1a8ac');
    expect(rose['--vn-error']).toBe('#fa6f18');
  });

  it('UL1g: has optical offsets for every font and size', () => {
    for (const f of LOOK_FONTS)
      for (const size of LOOK_OPTIONS.size) expect(OPTICAL_Y[f.id][size]).toBeTypeOf('number');
    expect(LOOK_OPTIONS.height).toEqual([16, 18, 20, 22, 24]);
    // a 12 px line in a 16 px box leaves 1 px: the optical padding never takes more than that
    expect(opticalY({ ...DEFAULT_LOOK, font: 'inter', size: 12, height: 16 })).toBe(1);
    expect(opticalY({ ...DEFAULT_LOOK, font: 'inter', size: 12, height: 18 })).toBe(2);
    expect(opticalY({ ...DEFAULT_LOOK, font: 'intertight', size: 11, height: 16 })).toBe(2);
    expect(LOOK_OPTIONS.radius).toEqual([0, 1, 2, 3, 4]);
    expect(LOOK_OPTIONS.pad).toEqual([4, 6, 8, 10]);
  });
});
