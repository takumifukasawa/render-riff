/**
 * M4F1: the size of a PNG, JPEG or WebP from its first bytes. A small file can hold a huge image, and a
 * decoder takes 4 bytes a pixel for it: that is refused before it is decoded.
 */

/** A longer side is not decoded. */
export const MAX_IMAGE_SIDE = 16384;

/** `[width, height]`; null = not told here (another format, a broken or a cut file). */
export function imageSize(data: Uint8Array): [number, number] | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  try {
    const [w, h] = pngSize(view) ?? jpegSize(view) ?? webpSize(view) ?? [0, 0];
    return w > 0 && h > 0 ? [w, h] : null;
  } catch {
    // a read past the end
    return null;
  }
}

/** What is wrong with an image that is too large to decode, or null. */
export function tooLargeImage(data: Uint8Array): string | null {
  const size = imageSize(data);
  if (!size || Math.max(...size) <= MAX_IMAGE_SIDE) return null;
  return `is ${size[0]} x ${size[1]}: an image over ${MAX_IMAGE_SIDE} pixels a side is not read`;
}

type Size = [number, number] | null;

/** Four characters as a number. */
const tag = (s: string): number => [...s].reduce((n, c) => n * 256 + c.charCodeAt(0), 0);

function pngSize(v: DataView): Size {
  if (v.getUint32(0) !== 0x89504e47 || v.getUint32(4) !== 0x0d0a1a0a) return null;
  return v.getUint32(12) === tag('IHDR') ? [v.getUint32(16), v.getUint32(20)] : null;
}

/** Among C0-CF: tables, and one that is reserved. */
const NO_FRAME: readonly number[] = [0xc4, 0xc8, 0xcc];

/** The first frame header (SOF); the segments before it are skipped by their length. */
function jpegSize(v: DataView): Size {
  if (v.getUint16(0) !== 0xffd8) return null;
  for (let at = 2; v.getUint8(at) === 0xff;) {
    const marker = v.getUint8(at + 1);
    if (marker === 0xff) {
      at++; // a fill byte
      continue;
    }
    // the pixels, or the end
    if (marker === 0xda || marker === 0xd9) return null;
    if (marker >= 0xc0 && marker <= 0xcf && !NO_FRAME.includes(marker))
      return [v.getUint16(at + 7), v.getUint16(at + 5)];
    const length = v.getUint16(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

function webpSize(v: DataView): Size {
  if (v.getUint32(0) !== tag('RIFF') || v.getUint32(8) !== tag('WEBP')) return null;
  const chunk = v.getUint32(12);
  if (chunk === tag('VP8X')) return [u24(v, 24) + 1, u24(v, 27) + 1];
  if (chunk === tag('VP8L')) {
    if (v.getUint8(20) !== 0x2f) return null;
    const bits = v.getUint32(21, true);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  if (chunk !== tag('VP8 ') || u24(v, 23) !== 0x2a019d) return null;
  return [v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff];
}

const u24 = (v: DataView, at: number): number => v.getUint16(at, true) + v.getUint8(at + 2) * 65536;
