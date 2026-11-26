/**
 * Bounds for section / decoded-image sizes before anything is allocated from them. The sizes come
 * from the link (or a .rrclip on disk) and are untrusted: a bad width/height must not reach
 * `createTexture`, `new ImageData` or a canvas resize.
 */
export const MAX_DIMENSION = 8192;
export const MAX_PIXELS = 4096 * 4096;

export function isSaneSize(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    height >= 1 &&
    width <= MAX_DIMENSION &&
    height <= MAX_DIMENSION &&
    width * height <= MAX_PIXELS
  );
}

/** Sane size AND the section holds at least `width*height*bytesPerPixel` bytes. */
export function isSaneSection(
  width: number,
  height: number,
  byteLength: number,
  bytesPerPixel: number,
): boolean {
  return isSaneSize(width, height) && byteLength >= width * height * bytesPerPixel;
}
