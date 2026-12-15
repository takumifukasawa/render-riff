/**
 * The Frames | Beats switch of the Timeline toolbar (decision 0037 §4.3, U3): one editor-session
 * setting (not in the file) for the ruler unit and the editing snap. Beats only works while the
 * shown timeline has a tempo: `timeUnitFor` answers `frames` without one, so a timeline without a
 * tempo never snaps to a grid that is not there. Plain module state (like the clip clipboard)
 * with a subscribe hook for the panel; the edit functions read `snapTargetFor` at call time, so
 * their signatures keep carrying `tpf` only.
 */
import { useSyncExternalStore } from 'react';
import type { TimelineTempo } from '@render-riff/timeline';
import { beatSnap, frameSnap, type SnapTarget } from './view-model-time';

/** Same values as the kit's `TimeUnit` (not imported: this file stays free of the kit's .tsx for the e2e project). */
export type TimeUnit = 'frames' | 'beats';

/** What the unit helpers need of a timeline. */
export type TempoAsset = { readonly tempo?: TimelineTempo; readonly tickResolution: number };

let unit: TimeUnit = 'frames';
const listeners = new Set<() => void>();

/** The unit the user picked (it may not apply: see `timeUnitFor`). */
export const getTimeUnit = (): TimeUnit => unit;

export function setTimeUnit(next: TimeUnit): void {
  if (next === unit) return;
  unit = next;
  for (const fn of [...listeners]) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** React: the picked unit; re-renders on a change. */
export const useTimeUnit = (): TimeUnit => useSyncExternalStore(subscribe, getTimeUnit);

/** The unit in force for `asset`: Beats only with a tempo. */
export const timeUnitFor = (asset: TempoAsset): TimeUnit =>
  unit === 'beats' && asset.tempo ? 'beats' : 'frames';

/** The snap target of `asset` now (Beats: the nearest quarter beat). */
export function snapTargetFor(asset: TempoAsset, ticksPerFrame: number): SnapTarget {
  return timeUnitFor(asset) === 'beats' && asset.tempo
    ? beatSnap(asset.tempo, asset.tickResolution, ticksPerFrame)
    : frameSnap(ticksPerFrame);
}
