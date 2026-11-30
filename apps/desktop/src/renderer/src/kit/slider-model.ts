/** Slider: value <-> position maths, the keyboard steps and the typed value. */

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

/** 0..1 position of a value. */
export function ratioOf(v: number, r: SliderRange): number {
  if (r.max <= r.min) return 0;
  return Math.min(1, Math.max(0, (v - r.min) / (r.max - r.min)));
}

/** The value at a 0..1 position (snapped). */
export function valueAtRatio(ratio: number, r: SliderRange): number {
  return snapValue(r.min + Math.min(1, Math.max(0, ratio)) * (r.max - r.min), r);
}

/** The pointer's 0..1 position along a track. */
export function ratioFromPointer(clientX: number, left: number, width: number): number {
  return width <= 0 ? 0 : Math.min(1, Math.max(0, (clientX - left) / width));
}

/**
 * The new value after a key: arrows = one step (Shift = ten), Page Up / Down = ten steps, Home /
 * End = min / max. Null = not a slider key.
 */
export function sliderKeyValue(
  key: string,
  shift: boolean,
  v: number,
  r: SliderRange,
): number | null {
  const big = (r.step > 0 ? r.step : (r.max - r.min) / 100) * 10;
  const one = r.step > 0 ? r.step : (r.max - r.min) / 100;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return snapValue(v + (shift ? big : one), r);
    case 'ArrowLeft':
    case 'ArrowDown':
      return snapValue(v - (shift ? big : one), r);
    case 'PageUp':
      return snapValue(v + big, r);
    case 'PageDown':
      return snapValue(v - big, r);
    case 'Home':
      return r.min;
    case 'End':
      return r.max;
    default:
      return null;
  }
}

/** A typed value ("0.5", " 3 ") -> the clamped, snapped number; null when it is not a number. */
export function parseTypedValue(text: string, r: SliderRange): number | null {
  const t = text.trim();
  if (t === '' || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? snapValue(v, r) : null;
}

/** The text shown for a value (no float noise, at most the step's decimals). */
export function formatValue(v: number, r: SliderRange): string {
  const d = Math.max(decimals(r.step), decimals(r.min));
  return v.toFixed(Math.min(d, 6));
}
