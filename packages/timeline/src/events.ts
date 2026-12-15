/**
 * Event pass (decision 0028 §10, 0037 §6): which markers fire in the frame the clock just stepped.
 * Playing frames only: `(prev, T]`; the start frame `[T0, T]`; the first advancing step after a
 * seek `[S, T]` (armed, `clock.passInclusive`); across a loop `(prev, end)` then `[0, T]`; a step
 * that crosses the end more than once (or whose `T` passes `prev` again) fires every marker in
 * `[0, end)` once, from `prev` on. A marker at `duration` fires only when the clock stops there
 * (`hold` / `stop`); after `duration` never. Seeks and pauses fire nothing.
 *
 * Order: "pass order" = tick order from `prev` (`passOrderKey`): across a loop the markers before
 * the end come first. A track's markers are in tick order (validation), so each track's part of a
 * pass is one or two index ranges found by binary search (`markerPassRange`): no allocation, no
 * scan of the markers outside the pass.
 */
import type { TimelineClock } from './clock';
import type { TimelineMarker } from './types';

/** The step covered every tick of the loop: several end crossings, or `T` back past `prev`. */
const fullLoop = (clock: TimelineClock): boolean => clock.wraps > 1 || clock.tick >= clock.prevTick;

/** Does `tick` lie in the pass the clock's last step made? */
export function markerFiresInPass(clock: TimelineClock, tick: number): boolean {
  const { prevTick: prev, tick: t } = clock;
  const above = clock.passInclusive ? tick >= prev : tick > prev;
  switch (clock.pass) {
    case 'start':
    case 'advance':
      return above && tick <= t;
    case 'wrap':
      if (tick < 0 || tick >= clock.duration) return false;
      return fullLoop(clock) || above || tick <= t;
    default:
      return false;
  }
}

/**
 * Sort key of a firing marker in pass order: its tick, plus `duration` for the part of a loop
 * pass after the end (`[0, ...]`). Ties keep track / list order (stable sorts).
 */
export function passOrderKey(clock: TimelineClock, tick: number): number {
  if (clock.pass !== 'wrap') return tick;
  const above = clock.passInclusive ? tick >= clock.prevTick : tick > clock.prevTick;
  return above ? tick : tick + clock.duration;
}

/** First index of `markers` (tick order) whose tick is >= `x` (`inclusive`) or > `x`. */
function lowerBound(markers: readonly TimelineMarker[], x: number, inclusive: boolean): number {
  let lo = 0;
  let hi = markers.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const t = markers[mid]!.tick;
    if (inclusive ? t < x : t <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The markers (tick order) that fire in the clock's last step, as index ranges in pass order:
 * `[r[0], r[1])` then, across a loop end, `[r[2], r[3])`. Returns the number of ranges (0-2).
 * `r` is the caller's reused 4-slot buffer.
 */
export function markerPassRange(
  clock: TimelineClock,
  markers: readonly TimelineMarker[],
  r: number[] | Int32Array,
): number {
  const pass = clock.pass;
  if (pass === 'none' || markers.length === 0) return 0;
  const prev = clock.prevTick;
  const t = clock.tick;
  const n = markers.length;
  const a = lowerBound(markers, prev, clock.passInclusive);
  if (pass !== 'wrap') {
    let b = a;
    while (b < n && markers[b]!.tick <= t) b++;
    if (b === a) return 0;
    r[0] = a;
    r[1] = b;
    return 1;
  }
  // across the loop end: [a, end) then [0, ...]; markers at or after `duration` never fire
  const end = clock.duration;
  let b = a;
  while (b < n && markers[b]!.tick < end) b++;
  let c = 0;
  while (c < n && markers[c]!.tick < 0) c++;
  // the part after the end stops before the first part's markers (each fires once)
  let d = c;
  if (fullLoop(clock)) d = a > c ? a : c;
  else while (d < a && markers[d]!.tick <= t) d++;
  let count = 0;
  if (b > a) {
    r[0] = a;
    r[1] = b;
    count = 1;
  }
  if (d > c) {
    r[count * 2] = c;
    r[count * 2 + 1] = d;
    count++;
  }
  return count;
}

const ranges = [0, 0, 0, 0];

/**
 * Append to `out` the markers (tick order) that fire in the clock's last step, in pass order.
 * Several tracks: call per track into the same `out`, then `sortPassMarkers(clock, out)` once.
 */
export function collectPassMarkers(
  clock: TimelineClock,
  markers: readonly TimelineMarker[],
  out: TimelineMarker[],
): void {
  const k = markerPassRange(clock, markers, ranges);
  for (let i = 0; i < k; i++) {
    const to = ranges[i * 2 + 1]!;
    for (let j = ranges[i * 2]!; j < to; j++) out.push(markers[j]!);
  }
}

/** In-place stable insertion sort of `out[from..]` in pass order (`passOrderKey`). */
export function sortPassMarkers(clock: TimelineClock, out: TimelineMarker[], from = 0): void {
  for (let i = from + 1; i < out.length; i++) {
    const m = out[i]!;
    const key = passOrderKey(clock, m.tick);
    let j = i - 1;
    while (j >= from && passOrderKey(clock, out[j]!.tick) > key) {
      out[j + 1] = out[j]!;
      j--;
    }
    out[j + 1] = m;
  }
}

/** In-place stable insertion sort of `out[from..]` by `tick`. */
export function sortMarkersByTick(out: TimelineMarker[], from = 0): void {
  for (let i = from + 1; i < out.length; i++) {
    const m = out[i]!;
    let j = i - 1;
    while (j >= from && out[j]!.tick > m.tick) {
      out[j + 1] = out[j]!;
      j--;
    }
    out[j + 1] = m;
  }
}
