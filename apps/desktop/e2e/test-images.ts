// Images the specs write into a project's `textures/`.
import { encodePng } from '../src/main/api/capture-png';

export type Rgb = readonly [number, number, number];

export const RED: Rgb = [255, 0, 0];
export const GREEN: Rgb = [0, 255, 0];
export const BLUE: Rgb = [0, 0, 255];
export const YELLOW: Rgb = [255, 255, 0];
export const WHITE: Rgb = [255, 255, 255];
export const BLACK: Rgb = [0, 0, 0];

export function png(size: number, at: (x: number, y: number) => Rgb): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) rgba.set([...at(x, y), 255], (y * size + x) * 4);
  return encodePng(rgba, size, size);
}
/** Quarters: top left, top right, bottom left, bottom right. */
export const quarters = (a: Rgb, b: Rgb, c: Rgb, d: Rgb) =>
  png(64, (x, y) => (y < 32 ? (x < 32 ? a : b) : x < 32 ? c : d));
