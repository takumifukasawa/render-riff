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

/* ---- UL2d2: the switch knob stretches along its motion by speed ---- */

/** Stretch per px/s of smoothed knob speed: width = base * (1 + STRETCH_K * |v|). */
export const STRETCH_K = 0.004;
/** The widest the knob gets, in knob widths. */
export const STRETCH_MAX = 1.8;
/** Time constant (s) of the velocity smoothing; it is also how fast the stretch relaxes. */
export const VELOCITY_TAU = 0.05;
/** Time constant (s) of the knob's ease to its end after a click / release. */
export const KNOB_EASE_TAU = 0.08;

/** One step of exponential smoothing of a signed velocity: `inst` is the speed of this frame. */
export function smoothVelocity(prev: number, inst: number, dt: number, tau: number): number {
  if (dt <= 0) return prev;
  return prev + (inst - prev) * (1 - Math.exp(-dt / tau));
}

/** One step of an exponential ease of `pos` toward `target` (frame-rate independent). */
export function easeToward(pos: number, target: number, dt: number, tau: number): number {
  if (dt <= 0) return pos;
  return pos + (target - pos) * (1 - Math.exp(-dt / tau));
}

/** The width factor (>= 1) for a velocity in px/s, capped at `max`. */
export function stretchFactor(v: number, k = STRETCH_K, max = STRETCH_MAX): number {
  return Math.max(1, Math.min(max, 1 + k * Math.abs(v)));
}

/**
 * The knob's box in the track: `pos` = the round knob's left offset from the off end (px), `d` =
 * its diameter, `inner` = the track's inner width, `v` = the smoothed velocity (px/s, + = toward
 * the on end). The leading edge stays where the round knob's would be and the trailing edge lags,
 * so the knob looks pulled toward the motion; the width never passes `inner` and the box stays
 * inside the track. The height is not changed.
 */
export function knobBox(
  pos: number,
  v: number,
  d: number,
  inner: number,
  k = STRETCH_K,
  max = STRETCH_MAX,
): { left: number; width: number } {
  const width = Math.min(d * stretchFactor(v, k, max), Math.max(d, inner));
  const left = v >= 0 ? pos + d - width : pos;
  return { left: Math.max(0, Math.min(Math.max(0, inner - width), left)), width };
}
