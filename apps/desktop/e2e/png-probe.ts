// Decode the filter-0 RGBA8 PNG main writes for game / scene captures, and probe it (api-capture,
// api-bridge specs).
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

export type DecodedPng = ReturnType<typeof decodePng>;

/** Decode the filter-0 RGBA8 PNG main writes for game / scene captures. */
export function decodePng(path: string): { width: number; height: number; rgba: Buffer } {
  const b = readFileSync(path);
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (off < b.length) {
    const len = b.readUInt32BE(off);
    const type = b.toString('ascii', off + 4, off + 8);
    const data = b.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    raw.copy(rgba, y * width * 4, y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1));
  return { width, height, rgba };
}

/** Mean rgb (0..255) of a 9x9 box around (u, v) (0..1, top-left) of a decoded PNG. */
export function probe(img: DecodedPng, u: number, v: number): [number, number, number] {
  const cx = Math.round(u * img.width);
  const cy = Math.round(v * img.height);
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = cy - 4; y <= cy + 4; y++)
    for (let x = cx - 4; x <= cx + 4; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const i = (y * img.width + x) * 4;
      for (let c = 0; c < 3; c++) sum[c]! += img.rgba[i + c]!;
      n++;
    }
  return sum.map((s) => s / Math.max(1, n)) as [number, number, number];
}

export const isRed = ([r, g, b]: [number, number, number]) => r > 90 && r > 1.6 * g && r > 1.6 * b;
