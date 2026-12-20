// UL1e: the accent presets; K1: their shades come from the vernia-ui theme (its own
// tests cover the contrast roles), so this checks the presets and what the lab passes to it.
import { describe, expect, it } from 'vitest';
import { contrast, hueDistance, oklchOf, themeColors } from 'vernia-ui';
import { ACCENTS, accentHex, type AccentId } from './accent';
import { DEFAULT_LOOK, lookToTheme } from './look';
import { TONES } from './tone';

const ids = ACCENTS.map((a) => a.id);
const colors = (accent: AccentId, muted: boolean, tone = DEFAULT_LOOK.tone) =>
  themeColors(lookToTheme({ ...DEFAULT_LOOK, accent, muted, tone }));

describe('accent presets', () => {
  it('offers blue (current), Koma rose, amber, teal, violet, mono, (UL1g) Live orange and the vernia-ui orange', () => {
    expect(ids).toEqual(['blue', 'rose', 'amber', 'teal', 'violet', 'mono', 'orange', 'vernia']);
    expect(accentHex('blue')).toBe('#0090ff');
    expect(accentHex('rose')).toBe('#c85168');
    expect(accentHex('mono')).toBe('#d4d4d8');
  });

  it.each(
    TONES.flatMap((t) =>
      ids.flatMap((id) => [[t.id, id, false] as const, [t.id, id, true] as const]),
    ),
  )('on the %s greys, %s (muted %s) keeps the contrast roles', (tone, id, muted) => {
    const field = TONES.find((t) => t.id === tone)!.input;
    const t = colors(id, muted, tone).accent;
    expect(contrast(t.fill, t.fillFg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.soft, field)).toBeGreaterThan(1.22);
    expect(contrast(t.soft, field)).toBeLessThan(1.45);
    expect(contrast(t.softActive, field)).toBeGreaterThan(contrast(t.soft, field));
    expect(contrast(t.line, field)).toBeGreaterThan(6);
  });

  it('mono has no hue and shows selection with a light grey and dark text', () => {
    const t = colors('mono', false).accent;
    expect(t.fill).toBe('#d4d4d8');
    expect(t.fillFg).toBe('#111113');
    expect(oklchOf(t.soft).c).toBeLessThan(0.02);
  });

  it('muted keeps the hue and lowers the chroma', () => {
    for (const id of ['blue', 'rose', 'amber', 'teal', 'violet', 'orange', 'vernia'] as const) {
      const a = oklchOf(colors(id, false).accent.fill);
      const m = oklchOf(colors(id, true).accent.fill);
      expect(m.c).toBeLessThan(a.c * 0.75);
      expect(hueDistance(a.h, m.h)).toBeLessThan(8);
    }
  });

  it('the error colour moves away from a red accent (Koma rose) and stays put otherwise', () => {
    expect(colors('blue', false).error).toBe('#ff6369');
    const rose = colors('rose', false);
    expect(hueDistance(oklchOf(rose.accent.fill).h, oklchOf(rose.error).h)).toBeGreaterThanOrEqual(
      30,
    );
  });
});
