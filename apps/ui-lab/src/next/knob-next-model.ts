/**
 * UL2e: the pure part of the Knob (KnobNext.tsx), a 0..1 value like a MIDI controller's knob.
 * - The arc runs from 7:30 to 4:30 (270°, angles in degrees clockwise from 12 o'clock).
 * - Dragging is vertical (up = more): KNOB_PX_PER_RANGE px cross the whole range at x1; Shift x10,
 *   Alt x0.1, Q snaps to KNOB_SNAP. The perpendicular (sideways) offset from the press changes the
 *   speed continuously, the way the number field's vertical offset does (speedAt with the x axis
 *   turned into its y: right = faster, left = finer), so Ctrl can hold the current factor.
 * - The fader (A, C) is a fixed overlay beside the knob whose track is KNOB_PX_PER_RANGE tall, so
 *   at x1 its value line stays under the pointer.
 */

export const KNOB_MIN_DEG = -135;
export const KNOB_MAX_DEG = 135;
export const KNOB_SWEEP_DEG = KNOB_MAX_DEG - KNOB_MIN_DEG;
/** Pixels of vertical travel for the whole 0..1 range at x1 (also the fader's track height). */
export const KNOB_PX_PER_RANGE = 150;
/** Q snaps to this step; the fader shows these ticks while Q is held. */
export const KNOB_SNAP = 0.1;
/** ↑ ↓ / wheel: one step, Shift = the snap step, Alt / Option = a fine step. */
export const KNOB_STEP = 0.01;
export const KNOB_FINE_STEP = 0.001;
/** Double-click reset animation (ms). */
export const KNOB_RESET_MS = 160;

export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const tidy = (v: number): number => Math.round(v * 1e6) / 1e6 + 0; // + 0: no -0

/** The pointer's angle for a value (degrees clockwise from 12 o'clock). */
export const valueToAngle = (v: number): number => KNOB_MIN_DEG + clamp01(v) * KNOB_SWEEP_DEG;

/** The value for an angle (clamped to the arc). */
export const angleToValue = (deg: number): number => clamp01((deg - KNOB_MIN_DEG) / KNOB_SWEEP_DEG);

/** A point on a circle of radius r at `deg` (clockwise from 12 o'clock), centre 0 0, y down. */
export function polar(deg: number, r: number): { x: number; y: number } {
  const a = (deg * Math.PI) / 180;
  return { x: tidy(Math.sin(a) * r), y: tidy(-Math.cos(a) * r) };
}

/** An SVG arc path from a0 to a1 (degrees, clockwise), or '' when it is empty. */
export function arcPath(r: number, a0: number, a1: number): string {
  if (a1 - a0 <= 0.01) return '';
  const s = polar(a0, r);
  const e = polar(a1, r);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${s.x} ${s.y}A${r} ${r} 0 ${large} 1 ${e.x} ${e.y}`;
}

/**
 * The value after a vertical move of `dy` px (down positive, so up = more) at speed 10^exp,
 * clamped to 0..1. The caller keeps the unsnapped value and snaps only what it emits.
 */
export const dragValue = (v: number, dy: number, exp: number): number =>
  clamp01(tidy(v - (dy * 10 ** exp) / KNOB_PX_PER_RANGE));

export const snapKnob = (v: number, snap: boolean): number =>
  snap ? tidy(Math.round(v / KNOB_SNAP) * KNOB_SNAP) : v;

/** The value at a viewport y on the fader track (top = 1, bottom = 0), clamped. */
export const valueAtTrackY = (y: number, trackTop: number, trackH: number): number =>
  clamp01(tidy(1 - (y - trackTop) / Math.max(1, trackH)));

/** The viewport y of a value's line on the track. */
export const trackYOf = (v: number, trackTop: number, trackH: number): number =>
  trackTop + (1 - clamp01(v)) * trackH;

/** A focused ↑ ↓ step: `step` 0.01, `snap` (Shift) 0.1, `fine` (Alt / Option) 0.001. */
export function knobKeyStep(v: number, dir: 1 | -1, size: 'step' | 'snap' | 'fine'): number {
  const d = size === 'snap' ? KNOB_SNAP : size === 'fine' ? KNOB_FINE_STEP : KNOB_STEP;
  return clamp01(tidy(v + dir * d));
}

/** A wheel notch while hovered: up (negative delta) = +0.01, Shift = ±0.1; 0 delta = no change.
 * Shift + wheel on macOS arrives as deltaX, so either axis counts. */
export function knobWheel(v: number, deltaY: number, deltaX: number, shift: boolean): number {
  const d = deltaY !== 0 ? deltaY : deltaX;
  if (d === 0) return v;
  return clamp01(tidy(v + -Math.sign(d) * (shift ? KNOB_SNAP : KNOB_STEP)));
}

/** Ease-out (cubic) at t in 0..1, for the double-click reset. */
export const easeOut = (t: number): number => 1 - (1 - clamp01(t)) ** 3;

/** The value `t` (0..1) into an animation from `from` to `to`. */
export const animateValue = (from: number, to: number, t: number): number =>
  tidy(from + (to - from) * easeOut(t));

export const formatKnob = (v: number): string => clamp01(v).toFixed(2);

// ---------- the fader overlay ----------

export type Rect = { left: number; top: number; width: number; height: number };
export type Size = { width: number; height: number };

/** The fader's size and where its track sits inside it (px). */
export type FaderBox = Size & { trackTop: number; trackH: number };
export const FADER_GAP_PX = 3;
export const FADER_MARGIN_PX = 8;

export type FaderPlacement = {
  left: number;
  top: number;
  /** the fader is right of the knob, or flipped to its left (no room on the right) */
  side: 'right' | 'left';
  /** the top was clamped into the viewport, so the value line is not at `lineY` */
  clamped: boolean;
};

/**
 * Where the fader goes (viewport px): beside the knob (right, or left when the right does not fit),
 * with the value's line at `lineY` (the press for A, the knob's centre for C); the top is clamped
 * inside the viewport margin, which moves the line off `lineY` near an edge (the value never jumps).
 */
export function placeFader(
  knob: Rect,
  value: number,
  lineY: number,
  box: FaderBox,
  view: Size,
): FaderPlacement {
  const m = FADER_MARGIN_PX;
  let left = knob.left + knob.width + FADER_GAP_PX;
  let side: FaderPlacement['side'] = 'right';
  if (left + box.width > view.width - m) {
    const flipped = knob.left - FADER_GAP_PX - box.width;
    if (flipped >= m) {
      left = flipped;
      side = 'left';
    }
  }
  left = Math.max(m, Math.min(left, view.width - m - box.width));
  const want = lineY - box.trackTop - (1 - clamp01(value)) * box.trackH;
  const top = Math.max(m, Math.min(want, view.height - m - box.height));
  return { left, top, side, clamped: Math.abs(top - want) > 0.5 };
}

// ---------- D: the knob enlarged in place ----------

/** The enlarged knob scales up / down over this long (ms); 0 under prefers-reduced-motion. */
export const KNOB_ZOOM_MS = 100;
/** The overlay (A's fader, D's enlarged knob) opens after a move of this many px ... */
export const KNOB_PRESS_PX = 3;
/** ... or after the press has been held this long (ms), so a double-click never flashes it. */
export const KNOB_PRESS_HOLD_MS = 150;

/** Whether a press has become a drag worth showing an overlay for. */
export const pressOpens = (movedPx: number, heldMs: number): boolean =>
  movedPx >= KNOB_PRESS_PX || heldMs >= KNOB_PRESS_HOLD_MS;

/** The enlarged knob's diameter (px) for a knob of diameter `d`: ~3-4x a row knob (72), 2x the 32 px one (64). */
export const zoomDiameter = (d: number): number => (d >= 30 ? 64 : 72);

export const ZOOM_MARGIN_PX = 4;

export type ZoomPlacement = {
  left: number;
  top: number;
  size: number;
  /** the knob's diameter / the enlarged one's: the scale the animation starts from / ends at */
  scale: number;
  /** the knob's centre inside the overlay (px), the animation's transform-origin */
  originX: number;
  originY: number;
};

/** Centred on the knob, shifted (not flipped) to stay inside the viewport margin. */
export function placeZoom(knob: Rect, view: Size): ZoomPlacement {
  const size = zoomDiameter(knob.width);
  const cx = knob.left + knob.width / 2;
  const cy = knob.top + knob.height / 2;
  const m = ZOOM_MARGIN_PX;
  const left = Math.max(m, Math.min(cx - size / 2, view.width - m - size));
  const top = Math.max(m, Math.min(cy - size / 2, view.height - m - size));
  return {
    left,
    top,
    size,
    scale: knob.width / size,
    originX: cx - left,
    originY: cy - top,
  };
}
