/**
 * Timeline panel view model, keys / clips in the visible range (decision 0029 §7: only the keys of
 * the visible time range are drawn). A row's `keys` are sorted by absolute tick (`buildRows`), so
 * the range is two binary searches; `createVisibleMemo` returns the same array while the row and
 * the range are unchanged, so an unchanged panel allocates nothing per frame.
 */
import type { Row, RowClip, RowKey } from './view-model-rows';

/** `[lo, hi)`: indices of the keys whose tick is in `[start, end]` (both ends inclusive). */
export function keyIndexRange(
  keys: readonly RowKey[],
  start: number,
  end: number,
): { lo: number; hi: number } {
  let a = 0;
  let b = keys.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (keys[m]!.tick < start) a = m + 1;
    else b = m;
  }
  const lo = a;
  b = keys.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (keys[m]!.tick <= end) a = m + 1;
    else b = m;
  }
  return { lo, hi: a };
}

/** Clips overlapping `[start, end]` (clips are sorted by start and do not overlap within a track). */
export function visibleClips(clips: readonly RowClip[], start: number, end: number): RowClip[] {
  return clips.filter((c) => c.start <= end && c.start + c.duration >= start);
}

type Entry = { start: number; end: number; keys: readonly RowKey[]; clips: readonly RowClip[] };

/** Visible keys and clips of a row, cached per row for the last range asked. */
export function createVisibleMemo(): {
  keys: (row: Row, start: number, end: number) => readonly RowKey[];
  clips: (row: Row, start: number, end: number) => readonly RowClip[];
} {
  const cache = new WeakMap<Row, Entry>();
  const entry = (row: Row, start: number, end: number): Entry => {
    const hit = cache.get(row);
    if (hit && hit.start === start && hit.end === end) return hit;
    const { lo, hi } = keyIndexRange(row.keys, start, end);
    const keys = lo === 0 && hi === row.keys.length ? row.keys : row.keys.slice(lo, hi);
    const e: Entry = { start, end, keys, clips: visibleClips(row.clips, start, end) };
    cache.set(row, e);
    return e;
  };
  return {
    keys: (row, start, end) => entry(row, start, end).keys,
    clips: (row, start, end) => entry(row, start, end).clips,
  };
}
