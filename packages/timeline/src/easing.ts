/**
 * Named easings (decision 0028 §3): `linear` and `<family><In|Out|InOut>` with Penner's standard
 * formulas. `Out(s) = 1 − In(1 − s)`, `InOut(s) = s < 0.5 ? In(2s)/2 : 1 − In(2 − 2s)/2`.
 * Every function is created once at module load: evaluating allocates nothing.
 *
 * Custom easings (`custom:<name>`) are bound by `easing-custom.ts` into a `BoundEasings` record;
 * `resolveEasing` looks a reference up once (at bind time), so the hot path calls a plain function.
 */
import {
  CUSTOM_EASING_PREFIX,
  EASING_FAMILIES,
  type EasingFamily,
  type EasingRef,
  type NamedEasing,
} from './types';

/** An easing `E(s)`, `E(0) = 0`, `E(1) = 1` (custom easings may overshoot in between). */
export type EasingFn = (s: number) => number;

/** Bound custom easings by name (without the `custom:` prefix). */
export type BoundEasings = Readonly<Record<string, EasingFn>>;

export const linearEasing: EasingFn = (s) => s;

const IN: Record<EasingFamily, EasingFn> = {
  sine: (s) => 1 - Math.cos((Math.PI * s) / 2),
  quad: (s) => s * s,
  cubic: (s) => s * s * s,
  quart: (s) => s * s * s * s,
  quint: (s) => s * s * s * s * s,
  expo: (s) => (s === 0 ? 0 : 2 ** (10 * s - 10)),
  circ: (s) => 1 - Math.sqrt(Math.max(0, 1 - s * s)),
};

const outOf =
  (f: EasingFn): EasingFn =>
  (s) =>
    1 - f(1 - s);
const inOutOf =
  (f: EasingFn): EasingFn =>
  (s) =>
    s < 0.5 ? f(2 * s) / 2 : 1 - f(2 - 2 * s) / 2;

const NAMED: Readonly<Record<NamedEasing, EasingFn>> = (() => {
  const table = { linear: linearEasing } as Record<NamedEasing, EasingFn>;
  for (const family of EASING_FAMILIES) {
    const f = IN[family];
    table[`${family}In`] = f;
    table[`${family}Out`] = outOf(f);
    table[`${family}InOut`] = inOutOf(f);
  }
  return table;
})();

/** The function of a named easing (unknown names fall back to `linear`; validate rejects them). */
export function namedEasing(name: NamedEasing): EasingFn {
  return NAMED[name] ?? linearEasing;
}

/** `E(s)` of a named easing. */
export function evalNamedEasing(name: NamedEasing, s: number): number {
  return namedEasing(name)(s);
}

/**
 * The function an easing reference stands for: absent -> `linear`, `custom:<name>` -> the bound
 * custom easing (missing -> `linear`; validate rejects unknown names), else the named easing.
 * Call at bind time, not per frame.
 */
export function resolveEasing(ref: EasingRef | undefined, easings?: BoundEasings): EasingFn {
  if (ref === undefined) return linearEasing;
  if (ref.startsWith(CUSTOM_EASING_PREFIX)) {
    const name = ref.slice(CUSTOM_EASING_PREFIX.length);
    return easings && Object.hasOwn(easings, name) ? easings[name]! : linearEasing;
  }
  return namedEasing(ref as NamedEasing);
}
