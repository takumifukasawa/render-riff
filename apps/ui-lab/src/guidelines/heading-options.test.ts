// UL3a: the spec table turns computed colours into hex and measures contrast on the panel.
import { describe, expect, it } from 'vitest';
import { HEADING_LEVELS, HEADING_OPTIONS, contrast, cssVarOf, hexOf } from './heading-options';

describe('heading options', () => {
  it('has three options and six levels', () => {
    expect(HEADING_OPTIONS.map((o) => o.id)).toEqual(['a', 'b', 'c']);
    expect(HEADING_LEVELS.map((l) => l.key)).toEqual([
      'panel',
      'section',
      'group',
      'label',
      'value',
      'meta',
    ]);
    expect(cssVarOf('section', 'size')).toBe('--gl-section-size');
  });

  it('reads computed colours as hex; transparent is none', () => {
    expect(hexOf('rgb(237, 238, 240)')).toBe('#edeef0');
    expect(hexOf('rgba(0, 0, 0, 0)')).toBeNull();
    expect(hexOf('color(srgb 0.5 0.5 0.5)')).toBe('#808080');
    expect(hexOf('color(srgb 1 1 1 / 0)')).toBeNull();
    expect(hexOf('#B0B4BA'.toLowerCase())).toBe('#b0b4ba');
    expect(hexOf('nonsense')).toBeNull();
  });

  it('measures WCAG contrast', () => {
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 5);
    // the research doc's numbers (1-3): value text on the field 13.70:1
    expect(contrast('#edeef0', '#212225')).toBeCloseTo(13.7, 1);
  });
});
