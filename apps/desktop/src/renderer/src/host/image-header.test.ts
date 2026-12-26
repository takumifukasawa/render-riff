// M4F1: the size of an image, read from its first bytes. Hand-made headers, no pixels.
import { describe, expect, it } from 'vitest';
import { imageSize, MAX_IMAGE_SIDE, tooLargeImage } from './image-header';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const be16 = (n: number) => [n >> 8, n & 255];
const be32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, n >> 8];
const le24 = (n: number) => [n & 255, (n >> 8) & 255, n >> 16];
const le32 = (n: number) => [...le24(n & 0xffffff), n >>> 24];

const png = (w: number, h: number) => [
  ...[0x89, ...ascii('PNG'), 13, 10, 26, 10],
  ...[...be32(13), ...ascii('IHDR'), ...be32(w), ...be32(h), 8, 6, 0, 0, 0],
];
const segment = (marker: number, body: number[]) => [
  ...[0xff, marker, ...be16(body.length + 2)],
  ...body,
];
const frame = (marker: number, w: number, h: number) =>
  segment(marker, [8, ...be16(h), ...be16(w), 1, 1, 0x11, 0]);
const jpeg = (...parts: number[][]) => [0xff, 0xd8, ...parts.flat()];
const webp = (chunk: string, body: number[]) => [
  ...[...ascii('RIFF'), ...le32(body.length + 12), ...ascii('WEBP')],
  ...[...ascii(chunk), ...le32(body.length), ...body],
];
const vp8 = (w: number, h: number) =>
  webp('VP8 ', [0x10, 0, 0, 0x9d, 0x01, 0x2a, ...le16(w), ...le16(h)]);
const vp8l = (w: number, h: number) =>
  webp('VP8L', [0x2f, ...le32(((w - 1) | ((h - 1) << 14)) >>> 0)]);
const vp8x = (w: number, h: number) =>
  webp('VP8X', [0x10, 0, 0, 0, ...le24(w - 1), ...le24(h - 1)]);

const size = (bytes: number[]) => imageSize(new Uint8Array(bytes));

// a picture inside the metadata has a frame header of its own: not the image's
const EXIF = segment(0xe1, [...ascii('Exif'), 0, 0, ...jpeg(frame(0xc0, 160, 120))]);

const FILES: [string, number[], [number, number]][] = [
  ['PNG', png(30000, 20), [30000, 20]],
  ['PNG, the largest side there is', png(0x7fffffff, 1), [0x7fffffff, 1]],
  ['JPEG', jpeg(segment(0xe0, ascii('JFIF\0')), frame(0xc0, 640, 480)), [640, 480]],
  ['JPEG, progressive, after Exif', jpeg(EXIF, frame(0xc2, 65535, 3)), [65535, 3]],
  ['JPEG, tables first, fill bytes', jpeg(segment(0xc4, [0, 1, 2, 3, 4, 5, 6]), [0xff, 0xff], frame(0xc1, 7, 9)), [7, 9]], // prettier-ignore
  ['WebP VP8', vp8(16383, 5), [16383, 5]],
  ['WebP VP8 with a scale in the top bits', vp8(0x4000 | 100, 0x8000 | 50), [100, 50]],
  ['WebP VP8L', vp8l(16384, 16384), [16384, 16384]],
  ['WebP VP8X', vp8x(100000, 70000), [100000, 70000]],
];

describe('imageSize', () => {
  for (const [name, bytes, expected] of FILES)
    it(`${name}; cut anywhere before the size: null`, () => {
      expect(size(bytes)).toEqual(expected);
      // a view into a larger buffer: its own bytes only
      const inside = new Uint8Array([1, 2, 3, ...bytes, 4]).subarray(3, 3 + bytes.length);
      expect(imageSize(inside)).toEqual(expected);
      const cuts = bytes.map((_, n) => size(bytes.slice(0, n)));
      const first = cuts.findIndex((c) => c !== null);
      for (const c of cuts.slice(0, first < 0 ? undefined : first)) expect(c).toBeNull();
      if (first >= 0) for (const c of cuts.slice(first)) expect(c).toEqual(expected);
    });

  it('null for what is no such header', () => {
    for (const bytes of [
      [],
      ascii('not an image, but long enough to have a header'),
      ascii('GIF89a\x10\x00\x10\x00'),
      jpeg(segment(0xda, [1, 2, 3]), frame(0xc0, 9, 9)), // the pixels came first
      jpeg([0xff, 0xe0, 0, 0], frame(0xc0, 9, 9)), // a segment of no length
      jpeg([1, 2, 3, 4], frame(0xc0, 9, 9)),
      jpeg(frame(0xc0, 9, 0)), // the height comes later in the file
      webp('ICCP', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      webp('VP8 ', [0x10, 0, 0, 1, 2, 3, 1, 1, 1, 1]),
      webp('VP8L', [0x2e, 1, 1, 1, 1]),
    ])
      expect(size(bytes)).toBeNull();
  });
});

describe('tooLargeImage', () => {
  it('names the size and the limit, for either side', () => {
    const told = (b: number[]) => tooLargeImage(new Uint8Array(b));
    expect(told(png(30000, 20))).toBe(
      'is 30000 x 20: an image over 16384 pixels a side is not read',
    );
    expect(told(vp8x(20, 16385))).toMatch(/^is 20 x 16385/);
    expect(told(png(MAX_IMAGE_SIDE, MAX_IMAGE_SIDE))).toBeNull();
    expect(told(ascii('no header'))).toBeNull();
  });
});
