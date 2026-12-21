/**
 * Custom easings (decision 0028 §3): `easings: {<name>: {keys: [{x, y, interpolation, ...}]}}`,
 * referenced as `custom:<name>`. Domain 0..1 (not timeline time), evaluated by the curve segment
 * rules with `tick -> x`, `h -> x_{i+1} − x_i`, tangents in dy/dx. The end keys `(0, 0)` and
 * `(1, 1)` are checked by `validateTimeline`; an `ease` segment inside uses a named easing only.
 */
import { bindKeys, evalCurve } from './curve';
import type { BoundEasings, EasingFn } from './easing';
import { CUSTOM_EASING_PREFIX, type CustomEasing, type TimelineTrack } from './types';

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

// ---- easing edits (EE4) -------------------------------------------------------------------------

/**
 * The names whose easing is another object in `next` than in `prev` (an edit of key data: the doc
 * ops share every untouched easing), or null when the set of names differs (a rename, delete or
 * new easing: every reference may change). Absent easings = no names.
 */
export function changedEasingNames(
  prev: Readonly<Record<string, CustomEasing>> | undefined,
  next: Readonly<Record<string, CustomEasing>> | undefined,
): ReadonlySet<string> | null {
  const out = new Set<string>();
  if (prev === next) return out;
  const pk = prev ? Object.keys(prev) : [];
  const nk = next ? Object.keys(next) : [];
  if (pk.length !== nk.length) return null;
  for (const name of pk) {
    if (!next || !Object.hasOwn(next, name)) return null;
    if (prev![name] !== next[name]) out.add(name);
  }
  return out;
}

/** The custom easing names a track references (key eases, clip ease in / out), per track object. */
const trackEasingRefs = new WeakMap<object, ReadonlySet<string>>();

function addRef(out: Set<string>, ref: unknown): void {
  if (typeof ref === 'string' && ref.startsWith(CUSTOM_EASING_PREFIX))
    out.add(ref.slice(CUSTOM_EASING_PREFIX.length));
}

function easingRefsOf(track: TimelineTrack): ReadonlySet<string> {
  let refs = trackEasingRefs.get(track);
  if (refs) return refs;
  const out = new Set<string>();
  const clips = (track as { clips?: readonly unknown[] }).clips ?? [];
  for (const c of clips as readonly {
    easeIn?: { ease?: unknown };
    easeOut?: { ease?: unknown };
    curves?: readonly { keys: readonly { ease?: unknown }[] }[];
  }[]) {
    addRef(out, c.easeIn?.ease);
    addRef(out, c.easeOut?.ease);
    for (const cv of c.curves ?? []) for (const k of cv.keys) addRef(out, k.ease);
  }
  refs = out;
  trackEasingRefs.set(track, refs);
  return refs;
}

/** Whether `track` references one of the custom easings `names` (cached per track object). */
export function trackUsesEasings(track: TimelineTrack, names: ReadonlySet<string>): boolean {
  if (names.size === 0) return false;
  for (const n of easingRefsOf(track)) if (names.has(n)) return true;
  return false;
}
