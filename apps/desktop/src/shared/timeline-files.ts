/**
 * F2 timeline files (decision 0028 §11 / §13, TL07): what main sends to the output and editor
 * windows about `<project>/timelines/<name>.timeline.json`. In A1 the files are read-only for the
 * app (no ops, no writes); a change on disk re-sends the whole snapshot.
 */
import type { TimelineAsset } from '@render-riff/timeline';

/**
 * - `ok`: parsed and validated.
 * - `bad`: the content was read and is unusable (too large, not JSON, invalid); a copy was made
 *   at `<file>.bad` (`kept` = false: that copy could not be made).
 * - `unreadable`: the file could not be read (EACCES, a lock on Windows, a link out of the
 *   project...); it may be fine, so no `.bad` copy is made.
 */
export type TimelineFileEntry =
  | { name: string; status: 'ok'; timeline: TimelineAsset }
  | { name: string; status: 'bad'; problems: string[]; kept: boolean }
  | { name: string; status: 'unreadable'; problem: string };

/** The state of the project's `timelines/` folder, entries sorted by name. */
export type TimelineSnapshot = {
  /** 1, 2, ... per snapshot main sent (a window drops an older one that arrives late). */
  seq: number;
  timelines: TimelineFileEntry[];
};

/** At most this many validation messages travel with a `bad` entry. */
export const MAX_TIMELINE_PROBLEMS = 20;
