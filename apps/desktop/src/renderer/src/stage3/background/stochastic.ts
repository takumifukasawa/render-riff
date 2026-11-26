/**
 * Stochastic transparency of the background (Rcam4 RcamBackground): each pixel is either written
 * fully (colour + depth) or discarded, with probability = opacity. Person and background opacity
 * are independent (`frontFill` for the person mask, `backFill` for the rest), and because a kept
 * pixel always writes its real depth, occlusion keeps working at any opacity (no sorting, no
 * blending against depth).
 *
 *   keep  <=>  hash(px) < lerp(backFill, frontFill, mask) * fade
 *
 * `fade` is the first-person weight (the background dissolves when leaving the phone view).
 * The hash is a PCG integer hash of the pixel (and an optional seed), mirrored bit-exactly by the
 * WGSL `bgHash01` in background/shaders.ts.
 */

/** PCG-RXS-M-XS 32-bit (Jarzynski & Olano 2020), u32 in / out. */
export function pcgHash(v: number): number {
  const state = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

/** Hash of an integer pixel position (+ seed) in [0, 1); 24-bit so it is exact in f32. */
export function hash01(x: number, y: number, seed = 0): number {
  const h = pcgHash((x >>> 0) + pcgHash((y >>> 0) + pcgHash(seed >>> 0)));
  return (h >>> 8) / 16777216;
}

/** Opacity of a background pixel: mask 0 = background (backFill), 1 = person (frontFill). */
export function fillThreshold(mask: number, frontFill: number, backFill: number, fade = 1): number {
  const m = Math.min(1, Math.max(0, mask));
  return (backFill + (frontFill - backFill) * m) * Math.min(1, Math.max(0, fade));
}

/** Rcam4: `discard if hash >= threshold`. Threshold 0 discards all, >= 1 keeps all. */
export function keepPixel(hash: number, threshold: number): boolean {
  return hash < threshold;
}
