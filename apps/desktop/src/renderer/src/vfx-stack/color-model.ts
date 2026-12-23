/**
 * VO1 (plan vfx-instances-followup.md): three linear float params as one colour. No React.
 *
 * - `groupColors`: which rows are one colour (the module's declaration says it, `color`).
 * - `ColorView`: what the colour field shows of the three values, as an sRGB hex and an intensity:
 *   intensity = max(1, the largest channel), hex = the colour / intensity. The values stay the
 *   exact ones: only an edit computes new ones, and picking the hex the values came with gives
 *   them back unrounded.
 *
 * The sRGB curve is the one of `@render-riff/gpu-pass` `color.ts` (the editor must not import a
 * renderer package, x1-boundary C2; color-model.test.ts compares the two).
 */
import { sameLive } from './live';

export type Rgb = readonly [number, number, number];
export type ColorChannelOf = { name: string; channel: 'r' | 'g' | 'b' };

const CHANNELS = ['r', 'g', 'b'] as const;

export type ColorGroup<T> = { name: string; rgb: readonly [T, T, T] };
export type ColorOrOne<T> = { color: ColorGroup<T> } | { one: T };

/**
 * The rows with every complete colour as one entry, at the place of its first channel. A colour
 * with a channel missing (it has no live param) stays single rows. `scope`: colours of different
 * scopes (modules) are apart.
 */
export function groupColors<T>(
  items: readonly T[],
  colorOf: (item: T) => ColorChannelOf | undefined,
  scope: (item: T) => string = () => '',
): ColorOrOne<T>[] {
  const keyOf = (item: T) => {
    const c = colorOf(item);
    return c && `${scope(item)}.${c.name}`;
  };
  const groups = new Map<string, ColorGroup<T>>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === undefined || groups.has(key)) continue;
    const rgb = CHANNELS.map((ch) =>
      items.find((x) => keyOf(x) === key && colorOf(x)!.channel === ch),
    );
    if (rgb.every((x) => x !== undefined))
      groups.set(key, { name: colorOf(item)!.name, rgb: rgb as unknown as [T, T, T] });
  }
  const out: ColorOrOne<T>[] = [];
  const done = new Set<string>();
  for (const item of items) {
    const key = keyOf(item);
    const color = key === undefined ? undefined : groups.get(key);
    if (!color) out.push({ one: item });
    else if (!done.has(key!)) {
      done.add(key!);
      out.push({ color });
    }
  }
  return out;
}

export function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** The three values, and the hex and intensity that show them. */
export type ColorView = { rgb: Rgb; hex: string; intensity: number };

/** Six decimals: far below one hex step (3e-4 in the darkest part). */
const tidy = (v: number): number => Math.round(v * 1e6) / 1e6;
const mapRgb = (c: Rgb, f: (v: number) => number): Rgb => [f(c[0]), f(c[1]), f(c[2])];

export const sameRgb = (a: Rgb, b: Rgb): boolean => a.every((v, i) => sameLive(v, b[i]!));

export function colorView(rgb: Rgb): ColorView {
  const intensity = Math.max(1, ...rgb);
  const hex2 = (v: number) =>
    Math.round(linearToSrgb(Math.min(1, Math.max(0, v / intensity))) * 255)
      .toString(16)
      .padStart(2, '0');
  return { rgb, hex: `#${rgb.map(hex2).join('')}`, intensity };
}

/** `base` (the colour at intensity 1) at `intensity`. */
function scaled(base: ColorView, hex: string, intensity: number): ColorView {
  if (intensity === base.intensity) return { ...base, hex };
  return { hex, intensity, rgb: mapRgb(base.rgb, (v) => tidy((v / base.intensity) * intensity)) };
}

/**
 * `view` with the colour `hex` (`#rrggbb`), the intensity kept. `origin`: the values the field came
 * with: their hex means exactly them, not the rounded colour.
 */
export function withHex(view: ColorView, hex: string, origin: ColorView): ColorView {
  if (hex === view.hex) return view;
  if (hex === origin.hex) return scaled(origin, hex, view.intensity);
  const at = (i: number) => srgbToLinear(parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255);
  return {
    hex,
    intensity: view.intensity,
    rgb: mapRgb([at(0), at(1), at(2)], (v) => tidy(v * view.intensity)),
  };
}

/** `view` with another intensity, the hue kept. */
export function withIntensity(view: ColorView, intensity: number, origin: ColorView): ColorView {
  if (intensity === view.intensity) return view;
  return scaled(view.hex === origin.hex ? origin : view, view.hex, intensity);
}

/** The user's last colour and the values the field came with before it. */
export type ColorMemory = { mine: ColorView; origin: ColorView } | null;

/**
 * What the field shows for `rgb`. The user's own hex and intensity while the values are still
 * theirs (a dark colour at intensity 4 keeps its 4; black keeps its intensity), else computed.
 */
export function shownColor(rgb: Rgb, memory: ColorMemory): { view: ColorView; origin: ColorView } {
  if (memory && sameRgb(memory.mine.rgb, rgb)) return { view: memory.mine, origin: memory.origin };
  const view = colorView(rgb);
  return { view, origin: view };
}
