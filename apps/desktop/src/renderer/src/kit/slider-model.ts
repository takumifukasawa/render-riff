/** Slider: snapping a NumberField edit to the step and the shown text. */

export type SliderRange = { min: number; max: number; step: number };

const decimals = (n: number): number => {
  const s = String(n);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Number(e[1]);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
};

/** `v` clamped into the range and snapped to the step (from min), without float noise. */
export function snapValue(v: number, r: SliderRange): number {
  if (!Number.isFinite(v)) return r.min;
  const c = Math.min(r.max, Math.max(r.min, v));
  if (!(r.step > 0)) return c;
  const snapped = r.min + Math.round((c - r.min) / r.step) * r.step;
  const d = Math.max(decimals(r.step), decimals(r.min));
  return Math.min(r.max, Math.max(r.min, Number(snapped.toFixed(d))));
}

/**
 * The value a NumberField edit means for the Slider: snapped to the step. A key step of the field
 * (1 % of the range) smaller than the Slider's step moves one step instead of snapping back.
 */
export function slideTo(raw: number, current: number, r: SliderRange): number {
  const v = snapValue(raw, r);
  if (v !== current || raw === current || !(r.step > 0)) return v;
  const keyStep = (r.max - r.min) / 100;
  if (Math.abs(Math.abs(raw - current) - keyStep) > keyStep * 1e-6) return v;
  return snapValue(current + Math.sign(raw - current) * r.step, r);
}

/** Decimals shown for a range: the step's (or min's), at most 6. */
export function precisionOf(r: SliderRange): number {
  return Math.min(Math.max(decimals(r.step), decimals(r.min)), 6);
}

/** The text shown for a value (no float noise, at most the step's decimals). */
export function formatValue(v: number, r: SliderRange): string {
  return v.toFixed(precisionOf(r));
}
