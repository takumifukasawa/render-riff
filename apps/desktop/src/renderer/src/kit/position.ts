/** Where a popup (select list, menu, tooltip) goes: pure geometry, kept inside the window. */
export type Rect = { left: number; top: number; width: number; height: number };
export type Size = { width: number; height: number };

export const EDGE_PX = 4;

export type PlaceOptions = {
  /** Preferred side of the anchor; flips to the other side when the box does not fit. */
  side?: 'bottom' | 'top';
  gap?: number;
  /** Match the anchor's width at least (select list). */
  minWidthOfAnchor?: boolean;
};

/** A popup box of `size` next to `anchor`, flipped when it does not fit, clamped into `viewport`. */
export function placePopup(
  anchor: Rect,
  size: Size,
  viewport: Size,
  opts: PlaceOptions = {},
): { left: number; top: number; side: 'bottom' | 'top'; minWidth?: number } {
  const gap = opts.gap ?? 2;
  const want = opts.side ?? 'bottom';
  const below = anchor.top + anchor.height + gap;
  const above = anchor.top - gap - size.height;
  const fitsBelow = below + size.height <= viewport.height - EDGE_PX;
  const fitsAbove = above >= EDGE_PX;
  const side =
    want === 'bottom'
      ? fitsBelow || !fitsAbove
        ? 'bottom'
        : 'top'
      : fitsAbove || !fitsBelow
        ? 'top'
        : 'bottom';
  const rawTop = side === 'bottom' ? below : above;
  const w = Math.max(size.width, opts.minWidthOfAnchor ? anchor.width : 0);
  const top = Math.max(EDGE_PX, Math.min(rawTop, viewport.height - size.height - EDGE_PX));
  const left = Math.max(EDGE_PX, Math.min(anchor.left, viewport.width - w - EDGE_PX));
  return { left, top, side, ...(opts.minWidthOfAnchor ? { minWidth: anchor.width } : {}) };
}

/** A point (context menu) as a zero-size anchor. */
export function pointRect(x: number, y: number): Rect {
  return { left: x, top: y, width: 0, height: 0 };
}
