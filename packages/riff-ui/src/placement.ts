/**
 * Where an overlay (popover, fader, enlarged control) goes in the viewport. All values are
 * viewport px; every result keeps the overlay inside the viewport minus a margin.
 */
import type { Rect, Size } from './geometry';

/** Gap between the anchor and the popover, and the margin it keeps from the viewport edges. */
export const POPOVER_GAP_PX = 4;
export const POPOVER_MARGIN_PX = 8;

/** `start` moved so that a span of `size` stays within `margin` of both ends of `view` (when it
 * cannot, it sits at the start margin). */
export const clampToView = (start: number, size: number, view: number, margin: number): number =>
  Math.max(margin, Math.min(start, view - margin - size));

/**
 * Where a popover of `size` goes for `anchor`: below, left edges aligned; above when it does not
 * fit below but fits above; always clamped inside the viewport margin.
 */
export function placePopover(anchor: Rect, size: Size, view: Size): { left: number; top: number } {
  const m = POPOVER_MARGIN_PX;
  const below = anchor.top + anchor.height + POPOVER_GAP_PX;
  const above = anchor.top - POPOVER_GAP_PX - size.height;
  let top = below;
  if (below + size.height > view.height - m && above >= m) top = above;
  top = clampToView(top, size.height, view.height, m);
  const left = clampToView(anchor.left, size.width, view.width, m);
  return { left, top };
}

/**
 * The left edge of an overlay `width` wide beside `anchor`: to its right, or flipped to its left
 * when the right does not fit and the left does; clamped inside the viewport margin.
 */
export function placeBeside(
  anchor: Rect,
  width: number,
  viewWidth: number,
  gap: number,
  margin: number,
): { left: number; side: 'right' | 'left' } {
  let left = anchor.left + anchor.width + gap;
  let side: 'right' | 'left' = 'right';
  if (left + width > viewWidth - margin) {
    const flipped = anchor.left - gap - width;
    if (flipped >= margin) {
      left = flipped;
      side = 'left';
    }
  }
  return { left: clampToView(left, width, viewWidth, margin), side };
}
