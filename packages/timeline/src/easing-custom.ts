/**
 * Custom easings (decision 0028 §3): `easings: {<name>: {keys: [{x, y, interpolation, ...}]}}`,
 * referenced as `custom:<name>`. Domain 0..1 (not timeline time), evaluated by the curve segment
 * rules with `tick -> x`, `h -> x_{i+1} − x_i`, tangents in dy/dx. The end keys `(0, 0)` and
 * `(1, 1)` are checked by `validateTimeline`; an `ease` segment inside uses a named easing only.
 */
import { bindKeys, evalCurve } from './curve';
import type { BoundEasings, EasingFn } from './easing';
import type { CustomEasing } from './types';

/** Bind one custom easing into `E(s)` (no allocation per call). */
export function bindCustomEasing(easing: CustomEasing): EasingFn {
  const keys = easing.keys;
  const c = bindKeys(
    keys,
    keys.map((k) => k.x),
    keys.map((k) => k.y),
    1,
  );
  return (s) => evalCurve(c, s);
}

/** Bind every custom easing of an asset, by name (a null-prototype record). */
export function bindEasings(
  easings: Readonly<Record<string, CustomEasing>> | undefined,
): BoundEasings {
  const out: Record<string, EasingFn> = Object.create(null);
  if (easings)
    for (const name of Object.keys(easings)) out[name] = bindCustomEasing(easings[name]!);
  return out;
}
