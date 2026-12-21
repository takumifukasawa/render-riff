/**
 * Custom easing editor, what lies under the pointer (EE2a, decision 0033 D4 / D7 with x in place of
 * ticks): handle geometry and the hit test. Priority: handles of the selected key > keys > curve.
 */
import {
  bindCustomEasing,
  bindKeys,
  type CustomEasing,
  type EasingKey,
  type HandleSide,
} from '@render-riff/timeline';
import { easingX, easingY, pxPerX, pxPerY, xToEasing, type EasingView } from './easing-view';

/** Handle length along the slope (px); a neighbour key nearer than `HANDLE_NEAR_PX` halves the distance. */
export const EASING_HANDLE_PX = 40;
export const EASING_HANDLE_NEAR_PX = 80;
/** The steepest handle on screen (degrees); keeps slopes finite. */
export const EASING_HANDLE_MAX_SCREEN_SLOPE = Math.tan((89 * Math.PI) / 180);

export type EasingHandleGeom = {
  readonly index: number;
  readonly side: HandleSide;
  readonly keyX: number;
  readonly keyY: number;
  readonly x: number;
  readonly y: number;
  /** dy/dx as evaluated. */
  readonly slope: number;
};

/** Screen slope (dy / dx, y downward) of a dy/dx slope. */
export const easingScreenSlope = (v: EasingView, slope: number): number =>
  (-slope * pxPerY(v)) / pxPerX(v);
/** dy/dx of a screen slope. */
export const easingValueSlope = (v: EasingView, screen: number): number =>
  (-screen * pxPerX(v)) / pxPerY(v);

/** Sides of key `i` whose segment is cubic (in: the segment from key i - 1). */
export function easingCubicSides(keys: readonly EasingKey[], i: number): HandleSide[] {
  const out: HandleSide[] = [];
  if (i > 0 && keys[i - 1]!.interpolation === 'cubic') out.push('in');
  if (i < keys.length - 1 && keys[i]!.interpolation === 'cubic') out.push('out');
  return out;
}

/** The handles of key `i`: cubic sides, `EASING_HANDLE_PX` along the resolved slope. */
export function easingKeyHandles(
  easing: CustomEasing,
  v: EasingView,
  i: number,
): EasingHandleGeom[] {
  const keys = easing.keys;
  const k = keys[i];
  if (!k) return [];
  const sides = easingCubicSides(keys, i);
  if (sides.length === 0) return [];
  const bound = bindKeys(
    keys,
    keys.map((q) => q.x),
    keys.map((q) => q.y),
    1,
  );
  const keyX = easingX(v, k.x);
  const keyY = easingY(v, k.y);
  const out: EasingHandleGeom[] = [];
  for (const side of sides) {
    const dir = side === 'out' ? 1 : -1;
    const slope = side === 'out' ? bound.outTangents[i]! : bound.inTangents[i]!;
    const nearPx = Math.abs(easingX(v, keys[i + dir]!.x) - keyX);
    const len = nearPx < EASING_HANDLE_NEAR_PX ? nearPx / 2 : EASING_HANDLE_PX;
    const m = easingScreenSlope(v, slope);
    const ux = 1 / Math.hypot(1, m);
    out.push({
      index: i,
      side,
      keyX,
      keyY,
      x: keyX + dir * len * ux,
      y: keyY + dir * len * m * ux,
      slope,
    });
  }
  return out;
}

export type EasingHitTolerances = { keyPx: number; handlePx: number; curvePx: number };
export const DEFAULT_EASING_HIT_TOLERANCES: EasingHitTolerances = {
  keyPx: 7,
  handlePx: 6,
  curvePx: 5,
};

export type EasingHit =
  | { kind: 'handle'; index: number; side: HandleSide }
  | { kind: 'key'; index: number }
  /** On the curve at easing x (for adding a key). */
  | { kind: 'curve'; x: number; y: number };

/**
 * What lies at pixel (px, py). `selected` = the selected key index (its handles are hit first).
 * Keys: the nearest within tolerance, the later one on a tie. Curve: vertical distance to the
 * curve at the pointer's x, in pixels.
 */
export function hitEasing(
  easing: CustomEasing,
  v: EasingView,
  px: number,
  py: number,
  selected: number | null,
  tol: EasingHitTolerances = DEFAULT_EASING_HIT_TOLERANCES,
): EasingHit | null {
  if (selected !== null) {
    for (const h of easingKeyHandles(easing, v, selected)) {
      if (Math.hypot(h.x - px, h.y - py) <= tol.handlePx)
        return { kind: 'handle', index: h.index, side: h.side };
    }
  }
  let best = -1;
  let bestD = tol.keyPx;
  easing.keys.forEach((k, i) => {
    const d = Math.hypot(easingX(v, k.x) - px, easingY(v, k.y) - py);
    if (d <= bestD) {
      best = i;
      bestD = d;
    }
  });
  if (best >= 0) return { kind: 'key', index: best };
  const x = xToEasing(v, px);
  if (x > 0 && x < 1) {
    const y = bindCustomEasing(easing)(x);
    if (Math.abs(easingY(v, y) - py) <= tol.curvePx) return { kind: 'curve', x, y };
  }
  return null;
}
