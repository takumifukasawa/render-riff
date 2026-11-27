import { describe, expect, it } from 'vitest';
import { halfToFloat } from '../readback';
import { identityLut, lutHalfRgba, parseCube, toHalf } from './lut';

const CUBE2 = `# comment
TITLE "test"
LUT_3D_SIZE 2
0 0 0
1 0 0
0 1 0
1 1 0
0 0 1
1 0 1
0 1 1
1 1 1
`;

describe('.cube LUT (T409)', () => {
  it('parses a 2^3 identity table, red fastest', () => {
    const l = parseCube(CUBE2);
    expect(l.size).toBe(2);
    expect(Array.from(l.rgb)).toEqual(Array.from(identityLut(2).rgb));
    expect(Array.from(l.rgb.slice(3, 6))).toEqual([1, 0, 0]);
  });

  it('rejects what it does not support, with the line', () => {
    expect(() => parseCube('LUT_1D_SIZE 4\n')).toThrow(/line 1.*1D/);
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0\n')).toThrow(/line 2/);
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0 0\n')).toThrow(/expected 8 data lines/);
    expect(() => parseCube('0 0 0\n')).toThrow(/LUT_3D_SIZE missing/);
    expect(() => parseCube('LUT_3D_SIZE 2\nDOMAIN_MAX 2 2 2\n')).toThrow(/domain/);
    expect(() => parseCube('LUT_3D_SIZE 1\n')).toThrow(/LUT_3D_SIZE/);
    expect(() => parseCube('FOO 1\n')).toThrow(/unknown keyword/);
  });

  it('float32 -> float16 round trips the values a LUT holds', () => {
    for (const v of [0, 1, 0.5, 0.25, 0.1, 0.999, 2, 1e-5, 65504]) {
      const back = halfToFloat(toHalf(v));
      expect(Math.abs(back - v)).toBeLessThanOrEqual(Math.max(Math.abs(v) * 1e-3, 6e-8));
    }
    expect(toHalf(1)).toBe(0x3c00);
    expect(toHalf(-2)).toBe(0xc000);
    expect(toHalf(1e9)).toBe(0x7c00);
    expect(Number.isNaN(halfToFloat(toHalf(NaN)))).toBe(true);
  });

  it('half texels carry alpha 1', () => {
    const t = lutHalfRgba(identityLut(2));
    expect(t.length).toBe(8 * 4);
    expect(t[3]).toBe(0x3c00);
    expect(t[4]).toBe(0x3c00); // second texel R = 1
  });
});
