/**
 * F2 timeline files (decision 0028 §11 / §13, TL07): what main sends to the output and editor
 * windows about `<project>/timelines/<name>.timeline.json`. In A1 the files are read-only for the
 * app (no ops, no writes); a change on disk re-sends the whole snapshot.
 */
import type { FrameRate, TimelineAsset } from '@render-riff/timeline';

/**
 * - `ok`: parsed and validated.
 * - `bad`: the content was read and is unusable (too large, not JSON, invalid); a copy was made
 *   at `<file>.bad` (`kept` = false: that copy could not be made).
 * - `unreadable`: the file could not be read (EACCES, a lock on Windows, a link out of the
 *   project...); it may be fine, so no `.bad` copy is made.
 */
export type TimelineFileEntry = (
  | { name: string; status: 'ok'; timeline: TimelineAsset }
  | { name: string; status: 'bad'; problems: string[]; kept: boolean }
  | { name: string; status: 'unreadable'; problem: string }
) & {
  /**
   * TB2 (decision 0029 §2): main's revision of this entry, new for every read of a changed file
   * and every app write (monotonic in one main process). Main always sets it; the editor looks
   * only at entries whose rev it has not seen (its own saves return theirs).
   */
  rev?: number;
};

/** TB2 `timeline:create` options: `duration` in display frames (default 600), `displayRate` (60/1). */
export type TimelineCreateOptions = { duration?: number; displayRate?: FrameRate };

/** TB2 `timeline:save` / `timeline:create` answer: the rev of the entry main now holds. */
export type TimelineWriteResult = { rev: number };

/** The state of the project's `timelines/` folder, entries sorted by name. */
export type TimelineSnapshot = {
  /** 1, 2, ... per snapshot main sent (a window drops an older one that arrives late). */
  seq: number;
  timelines: TimelineFileEntry[];
};

/** At most this many validation messages travel with a `bad` entry. */
export const MAX_TIMELINE_PROBLEMS = 20;
