/**
 * Custom easing editor, view box (EE2a): maps the easing domain (x 0..1, y free, overshoot
 * allowed, Q-EE4) to canvas pixels and back. Plain data + functions; no React.
 */
import { bindCustomEasing, type CustomEasing } from '@render-riff/timeline';

/** The plot box in canvas pixels plus the y range it shows (x always shows 0..1). */
export type EasingView = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly yMin: number;
  readonly yMax: number;
};

export const easingX = (v: EasingView, x: number): number => v.left + x * v.width;
export const easingY = (v: EasingView, y: number): number =>
  v.top + ((v.yMax - y) / (v.yMax - v.yMin)) * v.height;
export const xToEasing = (v: EasingView, px: number): number => (px - v.left) / v.width;
export const yToEasing = (v: EasingView, py: number): number =>
  v.yMax - ((py - v.top) / v.height) * (v.yMax - v.yMin);
/** Pixels per unit of y / x. */
export const pxPerY = (v: EasingView): number => v.height / (v.yMax - v.yMin);
export const pxPerX = (v: EasingView): number => v.width;

/** Samples used to find the curve's extent and to draw it. */
export const EASING_SAMPLES = 128;

/** The y extent of the curve (keys and samples), at least 0..1. */
export function easingYExtent(easing: CustomEasing): { min: number; max: number } {
  const f = bindCustomEasing(easing);
  let min = 0;
  let max = 1;
  for (let i = 0; i <= EASING_SAMPLES; i++) {
    const y = f(i / EASING_SAMPLES);
    if (y < min) min = y;
    if (y > max) max = y;
  }
  for (const k of easing.keys) {
    if (k.y < min) min = k.y;
    if (k.y > max) max = k.y;
  }
  return { min, max };
}

/**
 * A view of `w x h` pixels with `pad` around the plot: y covers 0..1 and any overshoot of the
 * curve, plus a margin of 10 % of the span. The caller refits on release, not during a drag.
 */
export function fitEasingView(w: number, h: number, pad: number, easing: CustomEasing): EasingView {
  const { min, max } = easingYExtent(easing);
  const margin = (max - min) * 0.1;
  return {
    left: pad,
    top: pad,
    width: Math.max(1, w - 2 * pad),
    height: Math.max(1, h - 2 * pad),
    yMin: min - margin,
    yMax: max + margin,
  };
}
