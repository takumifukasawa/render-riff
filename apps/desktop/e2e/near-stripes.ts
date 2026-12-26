// M4F3: a near view of an image of stripes one texel wide, a little less than one texel per pixel:
// the largest level must be read, so the stripes keep nearly their full contrast. A gradient twice
// as large as the pixel reads between two levels (half the contrast), a larger one plain grey. The far
// views of the same specs show the other side: a gradient that is too small.
import type { Page } from '@playwright/test';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import { BLACK, png, WHITE } from './test-images';

type Vec3 = [number, number, number];

const TEXELS = 64;
/** Not near a simple fraction: some pixels of a row meet the middle of a texel. */
const TEXELS_PER_PIXEL = 0.62;
/** The least contrast (1 = black to white, linear light) of a near view. */
export const NEAR_CONTRAST = 0.85;

export const stripes = () => png(TEXELS, (x) => (x % 2 ? WHITE : BLACK));

/** The side of a square on which the image has `TEXELS_PER_PIXEL`; `a` and `b`: 0.1 apart there. */
export async function nearSize(page: Page, a: Vec3, b: Vec3): Promise<number> {
  const pixels = await page.evaluate(
    ([a, b]) => {
      const [p, q] = [a, b].map((w) => window.__renderRiffStage3!.project(w, 'game')!);
      const graph = window.__renderRiffTest!.graph.json()!;
      return (q!.u - p!.u) * graph.views.find((v) => v.name === 'game')!.renderSize.width;
    },
    [a, b] as const,
  );
  return TEXELS / TEXELS_PER_PIXEL / (pixels / 0.1);
}

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** R and G of the albedo around `middle`: the brightest less the darkest pixel, in linear light. */
export async function nearContrast(page: Page, middle: Vec3): Promise<[number, number]> {
  const { data, channels } = await page.evaluate(async (w) => {
    const t = window.__renderRiffTest!;
    const p = window.__renderRiffStage3!.project(w, 'game')!;
    const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
    const [x, y] = [Math.round(p.u * size.width), Math.round(p.v * size.height)];
    const region = { x: x - 30, y: y - 4, width: 60, height: 8 };
    const r = await t.graph.read('game', 'gbuffer.albedo', region);
    return { data: Array.from(r.data), channels: r.channels };
  }, middle);
  const of = (c: number) => {
    const values = data.filter((_, i) => i % channels === c).map(linear);
    return Math.max(...values) - Math.min(...values);
  };
  return [of(0), of(1)];
}
