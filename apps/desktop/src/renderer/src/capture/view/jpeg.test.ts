import { describe, expect, it } from 'vitest';
import { decodeJpeg, jpegDimensions } from './jpeg';

/** SOI + APP0(16 bytes) + SOF0 claiming width x height. */
function fakeJpeg(width: number, height: number): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0)];
  const sof = [
    0xff,
    0xc0,
    0x00,
    0x0b,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    1,
    1,
    0x11,
    0,
  ];
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
}

describe('jpegDimensions', () => {
  it('reads SOF size', () => {
    expect(jpegDimensions(fakeJpeg(1920, 1440))).toEqual({ width: 1920, height: 1440 });
    expect(jpegDimensions(fakeJpeg(65535, 65535))).toEqual({ width: 65535, height: 65535 });
  });
  it('returns null for non-JPEG / truncated data', () => {
    expect(jpegDimensions(new Uint8Array([1, 2, 3, 4, 5]))).toBeNull();
    expect(jpegDimensions(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });
});

describe('decodeJpeg bounds', () => {
  it('refuses a tiny file that claims a huge bitmap before decoding', async () => {
    await expect(decodeJpeg(fakeJpeg(65535, 65535), 'bitmap')).rejects.toThrow(/refused/);
    await expect(decodeJpeg(new Uint8Array([1, 2, 3, 4]), 'bitmap')).rejects.toThrow(/refused/);
  });
});
