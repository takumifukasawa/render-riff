import { describe, expect, it } from 'vitest';
import { glyphOf, keyGlyphs, traceKeyGlyph } from './key-glyph';

/** A context that records the path calls. */
function recorder() {
  const calls: string[] = [];
  const ctx = new Proxy(
    {},
    {
      get:
        (_t, k: string) =>
        (...a: number[]) =>
          calls.push(`${k}(${a.map((n) => Math.round(n * 100) / 100).join(',')})`),
    },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

describe('RC6: glyph by interpolation', () => {
  it('cubic = circle, linear = diamond, ease = hourglass, constant = square, none = diamond', () => {
    expect(glyphOf('cubic')).toBe('circle');
    expect(glyphOf('linear')).toBe('diamond');
    expect(glyphOf('ease')).toBe('hourglass');
    expect(glyphOf('constant')).toBe('square');
    expect(glyphOf(null)).toBe('diamond');
  });

  it('left half = the previous key interpolation, right half = its own', () => {
    expect(keyGlyphs('linear', 'cubic')).toEqual({ left: 'diamond', right: 'circle' });
    expect(keyGlyphs('ease', 'ease')).toEqual({ left: 'hourglass', right: 'hourglass' });
  });

  it('the first key (no previous) shows its own on both sides', () => {
    expect(keyGlyphs(null, 'cubic')).toEqual({ left: 'circle', right: 'circle' });
  });

  it('a marker (no interpolation) is a diamond on both sides', () => {
    expect(keyGlyphs(null, null)).toEqual({ left: 'diamond', right: 'diamond' });
  });
});

describe('RC6: traceKeyGlyph', () => {
  it('the same shape on both sides is one closed path of that shape', () => {
    const { ctx, calls } = recorder();
    traceKeyGlyph(ctx, 'diamond', 'diamond', 10, 10, 5);
    expect(calls).toEqual([
      'beginPath()',
      'moveTo(10,5)',
      'lineTo(15,10)',
      'lineTo(10,15)',
      'lineTo(5,10)',
      'closePath()',
    ]);
  });

  it('different sides trace two half shapes in one path, each closed along the centre line', () => {
    const { ctx, calls } = recorder();
    traceKeyGlyph(ctx, 'diamond', 'square', 10, 10, 5);
    expect(calls.filter((c) => c === 'beginPath()')).toHaveLength(1);
    expect(calls.filter((c) => c === 'closePath()')).toHaveLength(2);
    // the left half stays at x <= 10, the right half at x >= 10
    const pts = calls
      .map((c) => /^(?:moveTo|lineTo)\(([\d.-]+),/.exec(c)?.[1])
      .filter(Boolean)
      .map(Number);
    expect(Math.min(...pts)).toBe(5);
    expect(Math.max(...pts)).toBe(15);
  });

  it('every shape stays inside the box x +- r, y +- r', () => {
    for (const g of ['circle', 'diamond', 'hourglass', 'square'] as const) {
      const { ctx, calls } = recorder();
      traceKeyGlyph(ctx, g, g === 'circle' ? 'square' : 'circle', 0, 0, 4);
      for (const c of calls) {
        const m = /^(?:moveTo|lineTo)\(([\d.-]+),([\d.-]+)\)/.exec(c);
        if (m) {
          expect(Math.abs(Number(m[1]))).toBeLessThanOrEqual(4);
          expect(Math.abs(Number(m[2]))).toBeLessThanOrEqual(4);
        }
      }
    }
  });
});
