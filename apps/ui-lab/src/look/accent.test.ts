// UL1e: accent presets and the shades derived from them (contrast roles of today's blue).
import { describe, expect, it } from 'vitest';
import {
  ACCENTS,
  FIELD_BG,
  accentCssVars,
  accentTokens,
  contrast,
  errorTone,
  hueDistance,
  oklchOf,
  type AccentId,
} from './accent';

const ids = ACCENTS.map((a) => a.id);

describe('accent presets', () => {
  it('offers blue (current), Koma rose, amber, teal, violet and mono', () => {
    expect(ids).toEqual(['blue', 'rose', 'amber', 'teal', 'violet', 'mono']);
    expect(ACCENTS.find((a) => a.id === 'blue')!.hex).toBe('#0090ff');
    expect(ACCENTS.find((a) => a.id === 'rose')!.hex).toBe('#c85168');
    expect(ACCENTS.find((a) => a.id === 'mono')!.hex).toBe('#d4d4d8');
  });

  it.each(ids.flatMap((id) => [[id, false] as const, [id, true] as const]))(
    '%s (muted %s) keeps the contrast roles',
    (id: AccentId, muted: boolean) => {
      const t = accentTokens(id, muted);
      // text on the accent fill
      expect(contrast(t.fill, t.fillFg)).toBeGreaterThanOrEqual(4.5);
      // the value bar sits about 1.3:1 above the field, the dragging bar a little more
      expect(contrast(t.soft, FIELD_BG)).toBeGreaterThan(1.22);
      expect(contrast(t.soft, FIELD_BG)).toBeLessThan(1.45);
      expect(contrast(t.softActive, FIELD_BG)).toBeGreaterThan(contrast(t.soft, FIELD_BG));
      // the value line is clearly brighter than the bar
      expect(contrast(t.line, FIELD_BG)).toBeGreaterThan(6);
      expect(contrast(t.line, t.soft)).toBeGreaterThan(4);
    },
  );

  it('mono has no hue and shows selection with a light grey and dark text', () => {
    const t = accentTokens('mono', false);
    expect(t.fill).toBe('#d4d4d8');
    expect(t.fillFg).toBe('#111113');
    expect(oklchOf(t.soft).c).toBeLessThan(0.02);
  });

  it('muted keeps the hue and lowers the chroma', () => {
    for (const id of ['blue', 'rose', 'amber', 'teal', 'violet'] as const) {
      const a = oklchOf(accentTokens(id, false).fill);
      const m = oklchOf(accentTokens(id, true).fill);
      expect(m.c).toBeLessThan(a.c * 0.75);
      expect(hueDistance(a.h, m.h)).toBeLessThan(8);
    }
  });

  it('the error tone moves away from a red accent (Koma rose) and stays put otherwise', () => {
    expect(errorTone('blue', false)).toBe('#ff6369');
    const rose = oklchOf(accentTokens('rose', false).fill);
    const err = oklchOf(errorTone('rose', false));
    expect(hueDistance(rose.h, err.h)).toBeGreaterThanOrEqual(30);
  });

  it('writes the --lab-accent-* variables', () => {
    const vars = accentCssVars('teal', true);
    for (const k of [
      '--lab-accent',
      '--lab-accent-fg',
      '--lab-accent-soft',
      '--lab-accent-soft-active',
      '--lab-accent-line',
      '--lab-status-error',
    ])
      expect(vars[k]).toMatch(/^#[0-9a-f]{6}$/);
  });
});
