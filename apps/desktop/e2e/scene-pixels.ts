// SV02f: read the engine-drawn Scene view parts back from the picture. The editor's 2D overlay
// canvas is gone; specs that read its pixels read the Scene view's `encoded` target (the
// output's render graph) at the same client point instead.
import type { Page } from '@playwright/test';
import { rgbaOf, type PaletteKey } from '../src/renderer/src/stage3/view/editor-palette';
import type {} from '../src/renderer/src/stage3/test-hook';

type Pt = { x: number; y: number };

/**
 * Retry a read that can come back null for a moment (the Scene view's graph is re-planned while
 * the parts change, so its render size can be missing for a frame); null after ~3 s.
 */
async function settled<T>(read: () => Promise<T | null>): Promise<T | null> {
  for (let i = 0; i < 30; i++) {
    const v = await read();
    if (v !== null) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}
export type Rgb = readonly [number, number, number];

/** A palette colour as the engine draws it (0..1). */
export const paletteRgb = (k: PaletteKey): Rgb => rgbaOf(k).slice(0, 3) as unknown as Rgb;

/**
 * Smallest max-channel distance (0..1) to `rgb` in the Scene view's `encoded` target within
 * `rCss` CSS px of the editor client point `pt` (null: off the picture / no Scene view).
 */
export async function scenePxDistance(
  editor: Page,
  output: Page,
  pt: Pt,
  rgb: Rgb,
  rCss = 1.5,
): Promise<number | null> {
  return settled(() => readDistance(editor, output, pt, rgb, rCss));
}

async function readDistance(
  editor: Page,
  output: Page,
  pt: Pt,
  rgb: Rgb,
  rCss: number,
): Promise<number | null> {
  const box = await editor.getByTestId('scene-view-canvas').boundingBox();
  if (!box || box.width <= 0) return null;
  return output.evaluate(
    async ([x, y, bx, by, bw, r, rgb]) => {
      const t = window.__renderRiffTest!;
      const size = t.graph.json()!.views.find((v) => v.name === 'scene')?.renderSize;
      if (!size) return null;
      const k = size.width / bw;
      const cx = (x - bx) * k;
      const cy = (y - by) * k;
      const rr = Math.max(1, Math.ceil(r * k));
      const x0 = Math.max(0, Math.round(cx - rr));
      const y0 = Math.max(0, Math.round(cy - rr));
      const x1 = Math.min(size.width - 1, Math.round(cx + rr));
      const y1 = Math.min(size.height - 1, Math.round(cy + rr));
      if (x1 < x0 || y1 < y0) return null;
      const px = await t.graph.read('scene', 'encoded', {
        x: x0,
        y: y0,
        width: x1 - x0 + 1,
        height: y1 - y0 + 1,
      });
      const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
      const [c0, c2] = bgra ? [2, 0] : [0, 2];
      let best = Infinity;
      for (let i = 0; i < px.data.length; i += px.channels)
        best = Math.min(
          best,
          Math.max(
            Math.abs(px.data[i + c0]! - rgb[0]),
            Math.abs(px.data[i + 1]! - rgb[1]),
            Math.abs(px.data[i + c2]! - rgb[2]),
          ),
        );
      return best;
    },
    [pt.x, pt.y, box.x, box.y, box.width, rCss, rgb] as const,
  );
}

/** The Scene view `encoded` colour (0..1) at the render pixel under the editor client point `pt`. */
export async function scenePxColor(editor: Page, output: Page, pt: Pt): Promise<Rgb | null> {
  return settled(() => readColor(editor, output, pt));
}

async function readColor(editor: Page, output: Page, pt: Pt): Promise<Rgb | null> {
  const box = await editor.getByTestId('scene-view-canvas').boundingBox();
  if (!box || box.width <= 0) return null;
  return output.evaluate(
    async ([x, y, bx, by, bw]) => {
      const t = window.__renderRiffTest!;
      const size = t.graph.json()!.views.find((v) => v.name === 'scene')?.renderSize;
      if (!size) return null;
      const k = size.width / bw;
      const cx = Math.round((x - bx) * k);
      const cy = Math.round((y - by) * k);
      if (cx < 0 || cy < 0 || cx >= size.width || cy >= size.height) return null;
      const px = await t.graph.read('scene', 'encoded', { x: cx, y: cy, width: 1, height: 1 });
      const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
      const [c0, c2] = bgra ? [2, 0] : [0, 2];
      return [px.data[c0]!, px.data[1]!, px.data[c2]!] as const;
    },
    [pt.x, pt.y, box.x, box.y, box.width] as const,
  );
}

/** Max-channel distance of two colours. */
export const rgbDistance = (a: Rgb, b: Rgb) => Math.max(...a.map((v, k) => Math.abs(v - b[k]!)));
