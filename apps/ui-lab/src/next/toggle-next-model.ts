/**
 * UL2d: the pure part of the On / Off inputs (ToggleNext.tsx), after Tweeq's InputSwitch /
 * InputCheckbox (paper Figure 13): a press and release toggles; a sideways drag sets the value by
 * direction (right = on, left = off, whatever it was), and the pointer can go back and forth until
 * the release. A vertical drag from one toggle across the toggles of the neighbouring rows sets
 * them all to the state the first one took (a "stroke", as in DAW track buttons).
 */

/** The axis a press has committed to once it moved past `threshold` px, or null (still a click). */
export function gestureAxis(dx: number, dy: number, threshold: number): 'x' | 'y' | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < threshold) return null;
  return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
}

/** The state of a sideways swipe: right of the press = on, left = off; null within the threshold
 * (the value stays as it was). */
export function swipeState(dx: number, threshold: number): boolean | null {
  if (Math.abs(dx) < threshold) return null;
  return dx > 0;
}

/** Where a switch's knob sits during a swipe, 0 = off end, 1 = on end: it starts at the value's
 * end and follows the pointer, clamped to the track. `travel` = the knob's travel in px. */
export function knobPos(start: boolean, dx: number, travel: number): number {
  const p = (start ? 1 : 0) + dx / Math.max(1, travel);
  return Math.max(0, Math.min(1, p));
}

/** The row under a pointer y, from the rows' vertical bounds (top, bottom), clamped to the first /
 * last row when the pointer is above / below them all. */
export function rowAtY(y: number, rows: readonly { top: number; bottom: number }[]): number {
  if (rows.length === 0) return -1;
  if (y < rows[0]!.top) return 0;
  for (let i = 0; i < rows.length; i++) if (y < rows[i]!.bottom) return i;
  return rows.length - 1;
}

/** The rows a stroke covers: every row between the first one and the one under the pointer. */
export function strokeRange(start: number, current: number): { from: number; to: number } {
  return { from: Math.min(start, current), to: Math.max(start, current) };
}

export const inStroke = (i: number, r: { from: number; to: number }): boolean =>
  i >= r.from && i <= r.to;

/** The values during a stroke: the covered rows take `state`, the others keep their value from
 * before the stroke (so moving back un-sets the rows left behind). */
export function applyStroke(
  before: readonly boolean[],
  start: number,
  current: number,
  state: boolean,
): boolean[] {
  const r = strokeRange(start, current);
  return before.map((v, i) => (inStroke(i, r) ? state : v));
}
