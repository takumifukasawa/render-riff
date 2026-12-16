import { describe, expect, it } from 'vitest';
import { contrast, hueDistance, oklchOf } from './color';
import {
  CSS_VAR_PREFIX,
  DEFAULT_THEME,
  THEME_CLASS,
  accentShades,
  applyTheme,
  createTheme,
  statusAwayFrom,
  themeColors,
  themeToCssVars,
} from './theme';

/** sample accents across the hue circle, a grey, and the default */
const ACCENTS = [
  '#0090ff',
  '#c85168',
  '#f5a524',
  '#12a594',
  '#8e4ec6',
  '#d4d4d8',
  '#ff9a2e',
  DEFAULT_THEME.accent,
];
/** value-field greys: lighter than a dark panel, and darker than a mid-grey panel */
const FIELDS = ['#212225', '#262626', '#181818'];
const STATUS = Object.values(DEFAULT_THEME.status);

describe('createTheme', () => {
  it('fills what is left out from the defaults, group by group', () => {
    const t = createTheme({ accent: '#12a594', greys: { panel: '#333333' }, font: { size: 12 } });
    expect(t.accent).toBe('#12a594');
    expect(t.greys.panel).toBe('#333333');
    expect(t.greys.input).toBe(DEFAULT_THEME.greys.input);
    expect(t.font).toEqual({ ...DEFAULT_THEME.font, size: 12 });
    expect(createTheme()).toEqual(DEFAULT_THEME);
  });

  it('defaults to an 11 px / 400 face in 18 px controls, 8 px padding and 3 px corners', () => {
    expect(DEFAULT_THEME.font.size).toBe(11);
    expect(DEFAULT_THEME.font.weight).toBe(400);
    expect(DEFAULT_THEME.font.family).toMatch(/^'Geist'/);
    expect(DEFAULT_THEME.controlHeight).toBe(18);
    expect(DEFAULT_THEME.padding).toBe(8);
    expect(DEFAULT_THEME.radius).toBe(3);
  });

  it('has its own accent, away from every status hue', () => {
    const a = oklchOf(DEFAULT_THEME.accent);
    for (const s of STATUS) expect(hueDistance(a.h, oklchOf(s).h)).toBeGreaterThanOrEqual(30);
  });
});

describe('accentShades', () => {
  it.each(ACCENTS.flatMap((a) => FIELDS.map((f) => [a, f] as const)))(
    '%s on %s keeps the contrast roles',
    (accent, field) => {
      for (const chroma of [1, 0.5]) {
        const t = accentShades(accent, field, chroma);
        // text on the accent fill
        expect(contrast(t.fill, t.fillFg)).toBeGreaterThanOrEqual(4.5);
        // the value bar sits about 1.3:1 above the field, the dragging bar a little more
        expect(contrast(t.soft, field)).toBeGreaterThan(1.22);
        expect(contrast(t.soft, field)).toBeLessThan(1.45);
        expect(contrast(t.softActive, field)).toBeGreaterThan(contrast(t.soft, field));
        // the value line is clearly brighter than the bar
        expect(contrast(t.line, field)).toBeGreaterThan(6);
      }
    },
  );

  it('keeps the line well above the bar on the default field', () => {
    for (const a of ACCENTS) {
      const t = accentShades(a, '#212225');
      expect(contrast(t.line, t.soft)).toBeGreaterThan(4);
    }
  });

  it('a grey accent is used as given, with dark text and grey shades', () => {
    const t = accentShades('#D4D4D8', '#212225', 0.5);
    expect(t.fill).toBe('#d4d4d8');
    expect(t.fillFg).toBe('#111113');
    expect(oklchOf(t.soft).c).toBeLessThan(0.02);
  });

  it('a lower chroma keeps the hue', () => {
    for (const a of ACCENTS.filter((x) => oklchOf(x).c > 0.02)) {
      const full = oklchOf(accentShades(a, '#212225').fill);
      const muted = oklchOf(accentShades(a, '#212225', 0.5).fill);
      expect(muted.c).toBeLessThan(full.c * 0.75);
      expect(hueDistance(full.h, muted.h)).toBeLessThan(8);
    }
  });

  it('moves the fill until its text reaches 4.5:1', () => {
    // neither dark nor white text reaches 4.5:1 on this rose as given
    expect(contrast('#c85168', '#111113')).toBeLessThan(4.5);
    expect(contrast('#c85168', '#ffffff')).toBeLessThan(4.5);
    const t = accentShades('#c85168', '#212225');
    expect(t.fill).not.toBe('#c85168');
    expect(contrast(t.fill, t.fillFg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('status colours', () => {
  it('stay at least 30 degrees of hue away from every coloured accent', () => {
    for (const a of ACCENTS) {
      const fill = oklchOf(accentShades(a, '#212225').fill);
      if (fill.c <= 0.06) continue;
      for (const s of STATUS)
        expect(
          hueDistance(fill.h, oklchOf(statusAwayFrom(s, accentShades(a, '#212225').fill)).h),
        ).toBeGreaterThanOrEqual(29.5);
    }
  });

  it('stay as given when the accent is far in hue, or grey', () => {
    expect(statusAwayFrom('#ff6369', '#0090ff')).toBe('#ff6369');
    expect(statusAwayFrom('#ff6369', '#d4d4d8')).toBe('#ff6369');
  });

  it('the invalid ring is the (turned) error colour', () => {
    const near = themeColors(createTheme({ accent: '#c85168' }));
    expect(near.invalid).toBe(near.error);
    expect(near.error).not.toBe(DEFAULT_THEME.status.error);
    expect(themeColors(createTheme({ accent: '#0090ff' })).invalid).toBe('#ff6369');
  });
});

describe('CSS variables', () => {
  it('writes every value under the library prefix', () => {
    const vars = themeToCssVars(DEFAULT_THEME);
    for (const k of Object.keys(vars)) expect(k.startsWith(CSS_VAR_PREFIX)).toBe(true);
    expect(vars['--rui-font-size']).toBe('11px');
    expect(vars['--rui-font-weight']).toBe('400');
    expect(vars['--rui-control-height']).toBe('18px');
    expect(vars['--rui-padding']).toBe('8px');
    expect(vars['--rui-radius']).toBe('3px');
    expect(vars['--rui-gap-control']).toBe('9px');
    expect(vars['--rui-input']).toBe(DEFAULT_THEME.greys.input);
    expect(vars['--rui-text-inert']).toBe(DEFAULT_THEME.text.inert);
    for (const k of ['accent', 'accent-fg', 'accent-soft', 'accent-soft-active', 'accent-line'])
      expect(vars[`--rui-${k}`]).toMatch(/^#[0-9a-f]{6}$/);
    expect(vars['--rui-focus']).toBe(vars['--rui-accent']);
    expect(vars['--rui-invalid']).toBe(vars['--rui-error']);
  });

  it('applyTheme writes the variables and marks the theme root', () => {
    const props = new Map<string, string>();
    const classes = new Set<string>();
    applyTheme(
      {
        style: { setProperty: (k: string, v: string | null) => void props.set(k, v ?? '') },
        classList: { add: (...c: string[]) => c.forEach((x) => classes.add(x)) },
      },
      DEFAULT_THEME,
    );
    expect(Object.fromEntries(props)).toEqual(themeToCssVars(DEFAULT_THEME));
    expect(classes.has(THEME_CLASS)).toBe(true);
  });
});
