import { describe, expect, it } from 'vitest';
import { alignedBytesPerRow, cropReadback, decodeRows, halfToFloat, texelFormat } from './readback';

describe('debug tap decoding', () => {
  it('half floats', () => {
    expect(halfToFloat(0x3c00)).toBe(1);
    expect(halfToFloat(0xc000)).toBe(-2);
    expect(halfToFloat(0x7bff)).toBe(65504);
    expect(halfToFloat(0x0001)).toBe(2 ** -24);
    expect(halfToFloat(0x7c00)).toBe(Infinity);
    expect(halfToFloat(0x7e00)).toBeNaN();
    expect(halfToFloat(0x3555)).toBeCloseTo(1 / 3, 3);
  });

  it('aligns rows to 256 bytes', () => {
    expect(alignedBytesPerRow(1, 8)).toBe(256);
    expect(alignedBytesPerRow(32, 8)).toBe(256);
    expect(alignedBytesPerRow(33, 8)).toBe(512);
  });

  it('unpads rgba16float rows into Float32Array', () => {
    const w = 2;
    const h = 2;
    const bpr = alignedBytesPerRow(w, 8);
    const buf = new ArrayBuffer(bpr * h);
    const halves = [0x3c00, 0x0000, 0x3800, 0x3c00]; // 1, 0, 0.5, 1
    for (let y = 0; y < h; y++)
      new Uint16Array(buf, y * bpr, w * 4).set([...halves, ...halves.map((x) => x ^ 0x8000)]);
    const r = decodeRows(buf, 'rgba16float', w, h, bpr);
    expect(r.data).toBeInstanceOf(Float32Array);
    expect(Array.from(r.data.slice(0, 8))).toEqual([1, 0, 0.5, 1, -1, -0, -0.5, -1]);
    expect(r.data.length).toBe(16);
  });

  it('8-bit formats come back as Uint8Array; depth32float as floats', () => {
    const bpr = 256;
    const buf = new ArrayBuffer(bpr * 2);
    new Uint8Array(buf, 0, 4).set([1, 2, 3, 4]);
    new Uint8Array(buf, bpr, 4).set([5, 6, 7, 8]);
    const r = decodeRows(buf, 'rgba8unorm', 1, 2, bpr);
    expect(Array.from(r.data)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const d = new ArrayBuffer(256);
    new Float32Array(d, 0, 1)[0] = 0.25;
    expect(Array.from(decodeRows(d, 'depth32float', 1, 1, 256).data)).toEqual([0.25]);
    expect(() => texelFormat('bc1-rgba-unorm')).toThrow(/not supported/);
  });
});

describe('debug tap crop (T415: depth formats are copied whole, then cropped)', () => {
  it('keeps the rows and channels of the sub-rectangle', () => {
    const data = new Float32Array(4 * 3).map((_, i) => i); // 4 x 3, one channel
    const r = cropReadback(
      { format: 'depth32float', width: 4, height: 3, channels: 1, data },
      1,
      1,
      2,
      2,
    );
    expect([r.width, r.height, r.channels]).toEqual([2, 2, 1]);
    expect(Array.from(r.data)).toEqual([5, 6, 9, 10]);
  });
});
