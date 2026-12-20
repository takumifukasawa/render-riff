/**
 * RS01: where the Scene view picture sits in its tab. The client debounces the size it reports
 * (SCENE_TAB_RESIZE_DEBOUNCE_MS), so while a dock splitter is dragged the frames keep the old
 * size; the canvas is placed at the frame's aspect, fitted inside the tab and centred (letterbox
 * in the editor background until the new size arrives) instead of being stretched to the tab.
 * Input (scene-view-input.ts) and hit-testing (scene-view-overlay.ts) read the canvas' client rect,
 * so they map through the same rect the picture is drawn in.
 */
export type PictureRect = { left: number; top: number; width: number; height: number };

/** The largest rect of the frame's aspect inside `box`, centred (contain). */
export function fitPicture(
  boxW: number,
  boxH: number,
  frameW: number,
  frameH: number,
): PictureRect {
  if (boxW <= 0 || boxH <= 0 || frameW <= 0 || frameH <= 0)
    return { left: 0, top: 0, width: Math.max(0, boxW), height: Math.max(0, boxH) };
  const s = Math.min(boxW / frameW, boxH / frameH);
  const width = frameW * s;
  const height = frameH * s;
  return { left: (boxW - width) / 2, top: (boxH - height) / 2, width, height };
}

/** A client point -> the frame pixel under it, through the rect the picture is drawn in. */
export function clientToFrame(
  rect: PictureRect,
  frameW: number,
  frameH: number,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  return {
    x: ((clientX - rect.left) / rect.width) * frameW,
    y: ((clientY - rect.top) / rect.height) * frameH,
  };
}

/** Place the canvas at the fitted rect of its frame size inside `box` (its offset parent). */
export function placePictureCanvas(canvas: HTMLCanvasElement, box: HTMLElement): PictureRect {
  const r = fitPicture(box.clientWidth, box.clientHeight, canvas.width, canvas.height);
  const s = canvas.style;
  s.position = 'absolute';
  s.left = `${r.left}px`;
  s.top = `${r.top}px`;
  s.width = `${r.width}px`;
  s.height = `${r.height}px`;
  return r;
}
