/**
 * GV01: where the Game view picture sits in its tab under the scale slider. Scale 0 = fit (the
 * frame's aspect, contained and centred: scene-view/picture-fit.ts `fitPicture`); scale k >= 1 =
 * k x the fitted size, centred, moved by `pan` (CSS px) and clamped so an overflowing picture
 * always covers the tab on that axis (a smaller axis stays centred). Input reads the same rect
 * (`clientToFrame`), so mapping stays correct through zoom / pan.
 */
import { fitPicture, type PictureRect } from '../scene-view/picture-fit';

export type Pan = { x: number; y: number };

/** The clamped pan for a picture of `w` x `h` in a box `boxW` x `boxH`. */
export function clampPan(boxW: number, boxH: number, w: number, h: number, pan: Pan): Pan {
  const ax = Math.max(0, (w - boxW) / 2);
  const ay = Math.max(0, (h - boxH) / 2);
  return { x: Math.max(-ax, Math.min(ax, pan.x)), y: Math.max(-ay, Math.min(ay, pan.y)) };
}

/** The picture's rect in the box (box-relative CSS px) and the pan actually applied. */
export function zoomPicture(
  boxW: number,
  boxH: number,
  frameW: number,
  frameH: number,
  scale: number,
  pan: Pan,
): { rect: PictureRect; pan: Pan } {
  const fit = fitPicture(boxW, boxH, frameW, frameH);
  const k = scale >= 1 ? scale : 1;
  const w = fit.width * k;
  const h = fit.height * k;
  const p = scale >= 1 ? clampPan(boxW, boxH, w, h, pan) : { x: 0, y: 0 };
  return {
    rect: { left: (boxW - w) / 2 + p.x, top: (boxH - h) / 2 + p.y, width: w, height: h },
    pan: p,
  };
}

/** A middle drag or an Alt + left drag pans the picture; a plain left drag keeps orbiting. */
export const isPanDrag = (e: { button: number; altKey: boolean }): boolean =>
  e.button === 1 || (e.button === 0 && e.altKey);

/**
 * Camera drags are normalised by the shown picture's height (stage3/view/input.ts `viewHeight`):
 * under zoom that is the zoomed rect's, so a drag across the visible picture turns the camera by
 * what is shown, not by the tab.
 */
export function mapDragToPicture<T extends { kind: string; viewHeight?: number }>(
  i: T,
  rect: PictureRect,
): T {
  return i.kind === 'drag' && rect.height > 0 ? { ...i, viewHeight: rect.height } : i;
}
