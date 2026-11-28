/**
 * The pure part of the inspector's number field (SC03, NumberField.tsx): drag-scrub maths, typed
 * entry parsing and the shown text.
 */

/** Pixels the pointer must travel before a press becomes a drag (else it is a click = typing). */
export const SCRUB_THRESHOLD_PX = 3;

/**
 * The value after a horizontal drag of `dx` px from `start`: `step` per pixel, x10 with Shift,
 * x0.1 with Alt; rounded to the step's precision so the field shows tidy numbers.
 */
export function scrubValue(
  start: number,
  dx: number,
  step: number,
  mods: { shift?: boolean; alt?: boolean } = {},
): number {
  const k = mods.shift ? 10 : mods.alt ? 0.1 : 1;
  const per = step * k;
  const v = start + dx * per;
  const digits = decimalsOf(per);
  return Number(v.toFixed(digits));
}

/** Decimal places of a step (0.01 -> 2, 1 -> 0, 0.25 -> 2). */
export function decimalsOf(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const s = String(step);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Number(e[1]);
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : Math.min(10, s.length - dot - 1);
}

/** The typed text as a finite number, or null (empty / not a number). */
export function parseNumberText(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/** The shown text: `precision` decimals, trailing zeros kept short ("1.50" -> "1.5"), no -0. */
export function formatNumber(v: number, precision: number): string {
  const s = v.toFixed(precision);
  const t = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  return t === '-0' ? '0' : t;
}
