/**
 * F6-6: the player canvas's size. The scene's output resolution keeps its aspect inside the
 * window (the rest is black, centred); `native` fills the window. The output renders the canvas
 * at its CSS size x `devicePixelRatio` (stage3-view.ts reads the global ratio), so a ratio above
 * `MAX_DPR` is capped by laying the canvas out smaller and scaling it up with a CSS transform.
 */
import {
  presetSize,
  type RenderResolutionPreset,
  type Size,
} from '../../desktop/src/renderer/src/host/render-resolution';

export const MAX_DPR = 2;

export type CanvasLayout = {
  /** Layout size (CSS px) the output reads (`clientWidth` x dpr = pixels). */
  width: number;
  height: number;
  /** CSS transform scale that brings the layout size to the shown size (1 when dpr <= MAX_DPR). */
  scale: number;
  /** Shown rectangle in the window (CSS px). */
  left: number;
  top: number;
  /** The canvas pixel size the output will configure. */
  pixels: Size;
};

export function playerCanvasLayout(
  win: Size,
  dpr: number,
  preset: RenderResolutionPreset,
): CanvasLayout {
  const target = presetSize(preset, win);
  const k = Math.min(win.width / target.width, win.height / target.height);
  const shownW = Math.max(1, Math.floor(target.width * k));
  const shownH = Math.max(1, Math.floor(target.height * k));
  const ratio = dpr > 0 ? dpr : 1;
  const scale = ratio > MAX_DPR ? ratio / MAX_DPR : 1;
  const width = shownW / scale;
  const height = shownH / scale;
  return {
    width,
    height,
    scale,
    left: Math.floor((win.width - shownW) / 2),
    top: Math.floor((win.height - shownH) / 2),
    pixels: { width: Math.round(width * ratio), height: Math.round(height * ratio) },
  };
}
