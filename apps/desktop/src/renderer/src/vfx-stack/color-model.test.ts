// VO1: three linear params as one colour: the conversion, no rounding of values nobody changed,
// and which rows are one colour.
import * as gpu from '@render-riff/gpu-pass';
import { describe, expect, it } from 'vitest';
import {
  colorView,
  groupColors,
  linearToSrgb,
  shownColor,
  srgbToLinear,
  withHex,
  withIntensity,
  type ColorChannelOf,
  type Rgb,
} from './color-model';

const SLOW: Rgb = [0.15, 0.45, 1].map(gpu.srgbToLinear) as unknown as Rgb;

describe('conversion', () => {
  it('is the sRGB curve of gpu-pass', () => {
    for (let v = 0; v <= 1; v += 1 / 64) {
      expect(srgbToLinear(v)).toBe(gpu.srgbToLinear(v));
      expect(linearToSrgb(v)).toBe(gpu.linearToSrgb(v));
    }
  });

  it('intensity = max(1, largest channel), hex = the colour / intensity', () => {
    expect(colorView([0, 0, 0])).toMatchObject({ hex: '#000000', intensity: 1 });
    expect(colorView([1, 1, 1])).toMatchObject({ hex: '#ffffff', intensity: 1 });
    expect(colorView([4, 0, 4])).toMatchObject({ hex: '#ff00ff', intensity: 4 });
    expect(colorView(SLOW)).toMatchObject({ hex: '#2673ff', intensity: 1, rgb: SLOW });
  });

  it('every grey hex survives a round trip, also at an intensity', () => {
    const white = colorView([1, 1, 1]);
    for (const i of [1, 2.5, 16])
      for (let n = 0; n < 256; n++) {
        const hex = `#${n.toString(16).padStart(2, '0').repeat(3)}`;
        const { rgb } = withHex({ ...white, hex: '#123456', intensity: i }, hex, white);
        expect(colorView(rgb.map((v) => v / i) as unknown as Rgb).hex).toBe(hex);
      }
  });

  it('a hex keeps the intensity; an intensity keeps the hue', () => {
    const v = colorView([4, 0, 0]);
    expect(withHex(v, '#00ff00', v)).toEqual({ hex: '#00ff00', intensity: 4, rgb: [0, 4, 0] });
    const w = colorView([2, 1, 0]);
    expect(withIntensity(w, 6, w)).toEqual({ hex: w.hex, intensity: 6, rgb: [6, 3, 0] });
  });

  it('the hex and the intensity the values came with give the same values, unrounded', () => {
    const v = colorView([SLOW[0] * 3, SLOW[1] * 3, 3]);
    expect(withHex(v, v.hex, v)).toBe(v);
    const other = withHex(v, '#ff8800', v);
    expect(withHex(other, v.hex, v).rgb).toEqual(v.rgb);
    expect(withIntensity(withIntensity(v, 8, v), 3, v).rgb).toEqual(v.rgb);
  });
});

describe('what the field shows after an edit', () => {
  it('keeps the hex and intensity of the user while the values are theirs', () => {
    const v = colorView([4, 4, 4]);
    const mine = withHex(v, '#800000', v);
    const memory = { mine, origin: v };
    expect(shownColor(mine.rgb, memory).view).toMatchObject({ hex: '#800000', intensity: 4 });
    // another value (MIDI, undo): computed again, and its own origin
    const seen = shownColor([0.5, 0, 0], memory);
    expect(seen.view).toEqual(colorView([0.5, 0, 0]));
    expect(seen.origin).toBe(seen.view);
  });
});

describe('groupColors', () => {
  type P = { id: string; m?: string; color?: ColorChannelOf };
  const ch = (name: string, m = ''): P[] =>
    (['r', 'g', 'b'] as const).map((channel) => ({
      id: `${m}${name}${channel}`,
      m,
      color: { name, channel },
    }));
  const names = (items: P[]) =>
    groupColors(
      items,
      (p) => p.color,
      (p) => p.m ?? '',
    ).map((x) => ('one' in x ? x.one.id : `${x.color.name}(${x.color.rgb.map((p) => p.id)})`));

  it('puts a colour at its first channel, in r g b order; the rest stays', () => {
    const [r, g, b] = ch('slow') as [P, P, P];
    expect(names([{ id: 'size' }, b, r, { id: 'x' }, g, ...ch('fast')])).toEqual([
      'size',
      'slow(slowr,slowg,slowb)',
      'x',
      'fast(fastr,fastg,fastb)',
    ]);
  });

  it('a colour without all its channels is single rows; modules are apart', () => {
    expect(names(ch('slow').slice(0, 2))).toEqual(['slowr', 'slowg']);
    expect(names([...ch('rgb', 'a'), ...ch('rgb', 'b')])).toEqual([
      'rgb(argbr,argbg,argbb)',
      'rgb(brgbr,brgbg,brgbb)',
    ]);
  });
});
