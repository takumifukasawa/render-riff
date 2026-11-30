/**
 * JPEG -> drawable decode, two ways, so the choice is measured not assumed:
 * - 'bitmap': createImageBitmap(Blob)
 * - 'imagedecoder': WebCodecs ImageDecoder -> VideoFrame
 * Default is DEFAULT_DECODER (imagedecoder, falls back to bitmap when ImageDecoder is missing); `VITE_CAPTURE_DECODER=bitmap` overrides it. See
 * docs/architecture.md (Capture debug view) for the measured numbers.
 */
import { isSaneSize } from './limits';

export type DecoderKind = 'bitmap' | 'imagedecoder';

const env = (import.meta.env?.['VITE_CAPTURE_DECODER'] as string | undefined) ?? '';
export const DEFAULT_DECODER: DecoderKind = env === 'bitmap' ? 'bitmap' : 'imagedecoder';

/**
 * Width/height from the JPEG SOF marker without decoding (null when none is found). Lets the
 * caller refuse a tiny file that claims a huge bitmap before the decoder allocates it.
 */
export function jpegDimensions(data: Uint8Array): { width: number; height: number } | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= data.length) {
    if (data[i] !== 0xff) return null;
    const marker = data[i + 1]!;
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2; // standalone markers
      continue;
    }
    const len = (data[i + 2]! << 8) | data[i + 3]!;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 9 > data.length) return null;
      return {
        height: (data[i + 5]! << 8) | data[i + 6]!,
        width: (data[i + 7]! << 8) | data[i + 8]!,
      };
    }
    if (marker === 0xda) return null; // scan data before any SOF: malformed
    i += 2 + len;
  }
  return null;
}

export interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  close(): void;
}

export async function decodeJpeg(data: Uint8Array, kind: DecoderKind): Promise<Decoded> {
  const dims = jpegDimensions(data);
  if (!dims || !isSaneSize(dims.width, dims.height)) {
    throw new Error(
      `jpeg refused: ${dims ? `${dims.width}x${dims.height}` : 'no frame header'} outside bounds`,
    );
  }
  if (kind === 'imagedecoder' && typeof ImageDecoder !== 'undefined') {
    const dec = new ImageDecoder({ data, type: 'image/jpeg' });
    try {
      const { image } = await dec.decode();
      return {
        source: image,
        width: image.displayWidth,
        height: image.displayHeight,
        close: () => image.close(),
      };
    } finally {
      dec.close();
    }
  }
  const bmp = await createImageBitmap(
    new Blob([data as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }),
  );
  return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
}

/** Mean decode ms of `n` runs (after one warm-up) for each decoder. Dev measurement helper. */
export async function benchDecoders(
  data: Uint8Array,
  n = 30,
): Promise<Record<DecoderKind, number>> {
  const out = { bitmap: 0, imagedecoder: 0 } as Record<DecoderKind, number>;
  for (const kind of ['bitmap', 'imagedecoder'] as const) {
    (await decodeJpeg(data, kind)).close();
    const t0 = performance.now();
    for (let i = 0; i < n; i++) (await decodeJpeg(data, kind)).close();
    out[kind] = (performance.now() - t0) / n;
  }
  return out;
}

/** Synthetic noisy gradient JPEG at device-like size (iPhone frames are ~1920x1440) for the bench. */
export async function syntheticJpeg(width = 1920, height = 1440): Promise<Uint8Array> {
  const c = new OffscreenCanvas(width, height);
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, width, height);
  // token-exempt: a generated test picture, not UI
  g.addColorStop(0, '#3a6');
  g.addColorStop(1, '#a36'); // token-exempt: a generated test picture, not UI
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, width, height);
  for (let i = 0; i < 4000; i++) {
    ctx.fillStyle = `hsl(${(i * 37) % 360} 60% 50%)`; // token-exempt: generated test picture
    ctx.fillRect((i * 97) % width, (i * 193) % height, 24, 24);
  }
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return new Uint8Array(await blob.arrayBuffer());
}
