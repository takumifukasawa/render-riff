/**
 * Event pass (decision 0028 §10): which markers fire in the frame the clock just stepped.
 * Playing frames only: `(prev, T]`; the start frame `[T0, T]`; across a loop `(prev, end)` then
 * `[0, T]`; seeks and pauses fire nothing. Several in one frame come in tick order (stable).
 */
import type { TimelineClock } from './clock';
import type { TimelineMarker } from './types';

/** Does `tick` lie in the pass the clock's last step made? */
export function markerFiresInPass(clock: TimelineClock, tick: number): boolean {
  const { prevTick: prev, tick: t } = clock;
  switch (clock.pass) {
    case 'start':
      return tick >= prev && tick <= t;
    case 'advance':
      return tick > prev && tick <= t;
    case 'wrap':
      return (tick > prev && tick < clock.duration) || (tick >= 0 && tick <= t);
    default:
      return false;
  }
}

/**
 * Append to `out` the markers (any order) that fire in the clock's last step, in tick order.
 * Several tracks: call per track into the same `out`, then `sortMarkersByTick(out)` once.
 */
export function collectPassMarkers(
  clock: TimelineClock,
  markers: readonly TimelineMarker[],
  out: TimelineMarker[],
): void {
  if (clock.pass === 'none') return;
  const from = out.length;
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i]!;
    if (markerFiresInPass(clock, m.tick)) out.push(m);
  }
  sortMarkersByTick(out, from);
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
