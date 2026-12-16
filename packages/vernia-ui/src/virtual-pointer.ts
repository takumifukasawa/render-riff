/**
 * Scaled motion on absolute picks (a plane, strip, wheel or disc where a press sets the value under
 * the pointer). Once Shift or Alt is held (factor != 1) the pick turns relative for the rest of the
 * drag: a virtual pointer moves by the pointer's motion times the factor, kept inside the box, and
 * the value is read under it. Releasing the key keeps it relative at x1, so the value does not jump
 * back to the pointer.
 */
import type { Point, Rect } from './geometry';

export type VirtualPointer = {
  /** where the value is read */
  eff: Point;
  /** the real pointer at the last move */
  last: Point;
  /** a key changed the factor during this drag */
  relative: boolean;
};

export const startVirtualPointer = (p: Point): VirtualPointer => ({
  eff: p,
  last: p,
  relative: false,
});

export function moveVirtualPointer(
  vp: VirtualPointer,
  p: Point,
  factor: number,
  box: Rect,
): VirtualPointer {
  const relative = vp.relative || factor !== 1;
  if (!relative) return { eff: p, last: p, relative };
  const cx = (x: number) => Math.min(box.left + box.width, Math.max(box.left, x));
  const cy = (y: number) => Math.min(box.top + box.height, Math.max(box.top, y));
  return {
    eff: {
      x: cx(vp.eff.x + (p.x - vp.last.x) * factor),
      y: cy(vp.eff.y + (p.y - vp.last.y) * factor),
    },
    last: p,
    relative,
  };
}
