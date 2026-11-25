/** ARConfidenceLevel 0 low / 1 medium / 2 high -> 3 colours (anything else: neutral grey). */
export const CONFIDENCE_PALETTE: readonly (readonly [number, number, number])[] = [
  [220, 60, 60], // 0 low: red
  [235, 190, 50], // 1 medium: amber
  [60, 190, 90], // 2 high: green
];
export const CONFIDENCE_UNKNOWN: readonly [number, number, number] = [90, 90, 90];

export function confidenceRgb(level: number): readonly [number, number, number] {
  return CONFIDENCE_PALETTE[level] ?? CONFIDENCE_UNKNOWN;
}

/** u8 confidence rows (tight, `width` bytes) -> RGBA bytes. */
export function confidenceToRgba(
  src: Uint8Array,
  width: number,
  height: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const [r, g, b] = confidenceRgb(src[i] ?? 255);
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Person mask (0 background, 255 person) -> RGBA: `alpha` scales the person pixels (0..1). */
export function maskToRgba(
  src: Uint8Array,
  width: number,
  height: number,
  alpha: number,
  background = false,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const v = src[i] ?? 0;
    const o = i * 4;
    if (background) {
      out[o] = out[o + 1] = out[o + 2] = v;
      out[o + 3] = 255;
    } else {
      out[o] = 255;
      out[o + 1] = 40;
      out[o + 2] = 160;
      out[o + 3] = Math.round((v / 255) * alpha * 255);
    }
  }
  return out;
}
