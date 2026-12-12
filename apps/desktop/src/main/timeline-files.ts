/**
 * F2 timeline files (decision 0028 §11 / §13, TL07): reads `<project>/timelines/<name>.timeline.json`
 * into a `TimelineSnapshot`. Read-only (A1: no ops, no writes to timeline files). Follows the scene
 * file convention (scene-file.ts): the size is checked on disk first; a file whose content is
 * unusable (too large, not JSON, invalid) is copied to `<file>.bad`; a file that could not be
 * *read* may be fine, so it is reported `unreadable` without a copy.
 * Unchanged files (same size + mtime) are not read again.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import {
  MAX_TIMELINE_FILE_BYTES,
  TIMELINES_DIR,
  TIMELINE_FILE_SUFFIX,
  isTimelineName,
  parseTimelineFile,
  timelineFileName,
} from '@render-riff/timeline';
import {
  MAX_TIMELINE_PROBLEMS,
  type TimelineFileEntry,
  type TimelineSnapshot,
} from '../shared/timeline-files';
import { assertRealInside, projectPath } from './project-root';
import { copyBackupNoLinks } from './safe-backup';

/** `<root>/timelines/<name>.timeline.json` (throws on an invalid name). */
export function timelinePath(root: string, name: string): string {
  return projectPath(root, ...timelineFileName(name).split('/'));
}

export function timelineBackupPath(path: string): string {
  return `${path}.bad`;
}

/** Timeline names among directory entries: regular files `<valid name>.timeline.json`, sorted. */
export function timelineNamesFrom(
  entries: readonly { name: string; isFile(): boolean }[],
): string[] {
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(TIMELINE_FILE_SUFFIX))
    .map((e) => e.name.slice(0, -TIMELINE_FILE_SUFFIX.length))
    .filter((n) => isTimelineName(n))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Whether a directory-watch event can concern the timelines: `filename` is null (unknown), the
 * `timelines` folder itself (it appeared / went away, watched from the project root), or a
 * timeline file. A `.bad` copy or a temp file never counts (our own `.bad` must not loop).
 */
export function isTimelineWatchEvent(filename: string | null): boolean {
  if (filename === null) return true;
  const base = filename.split(/[\\/]/).pop() ?? filename;
  return base === TIMELINES_DIR || base.endsWith(TIMELINE_FILE_SUFFIX);
}

/** What identifies a read: unchanged signature = no new read. */
export function fileSignature(s: { size: number; mtimeMs: number }): string {
  return `${s.size}:${s.mtimeMs}`;
}

export type TimelineCacheEntry = { sig: string; entry: TimelineFileEntry };
/** Per project: what the last scan found (name -> signature + entry). */
export type TimelineCache = Map<string, TimelineCacheEntry>;

/** True when `next` differs from `prev` in its names or any signature. */
export function cacheChanged(prev: TimelineCache, next: TimelineCache): boolean {
  if (prev.size !== next.size) return true;
  for (const [name, v] of next) if (prev.get(name)?.sig !== v.sig) return true;
  return false;
}

/** A file changed within this long ago is re-read once after `RETRY_DELAY_MS` before it counts as bad. */
const RECENT_WRITE_MS = 1000;
const RETRY_DELAY_MS = 200;

async function readEntry(
  root: string,
  name: string,
  log: (msg: string) => void,
): Promise<TimelineCacheEntry> {
  const path = timelinePath(root, name);
  const file = timelineFileName(name);
  const unreadable = (sig: string, e: unknown): TimelineCacheEntry => {
    const problem = `could not be read (${String(e)})`;
    log(`[timeline] ${file} ${problem}`);
    return { sig, entry: { name, status: 'unreadable', problem } };
  };
  /** The content was read and is bad: keep a copy at `<file>.bad`. */
  const bad = async (sig: string, problems: string[]): Promise<TimelineCacheEntry> => {
    const to = timelineBackupPath(path);
    let kept = true;
    try {
      await copyBackupNoLinks(path, to);
    } catch {
      kept = false;
    }
    log(
      `[timeline] ${file} is unusable: ${problems[0] ?? ''} (${kept ? `kept a copy at ${to}` : 'could not keep a copy'})`,
    );
    return {
      sig,
      entry: { name, status: 'bad', problems: problems.slice(0, MAX_TIMELINE_PROBLEMS), kept },
    };
  };
  let sig = 'unknown';
  try {
    await assertRealInside(root, path); // RV01: a linked timelines/ may not lead out
    const s = await stat(path);
    sig = fileSignature(s);
    if (s.size > MAX_TIMELINE_FILE_BYTES)
      return await bad(sig, [
        `${file}: too large (${s.size} bytes, limit ${MAX_TIMELINE_FILE_BYTES})`,
      ]);
    let text = await readFile(path, 'utf8');
    let r = parseTimelineFile(text, file);
    if (!r.ok && Date.now() - s.mtimeMs < RECENT_WRITE_MS) {
      // modified a moment ago: a non-atomic write may be half done; read once more before judging
      await new Promise((res) => setTimeout(res, RETRY_DELAY_MS));
      const s2 = await stat(path);
      sig = fileSignature(s2);
      if (s2.size > MAX_TIMELINE_FILE_BYTES)
        return await bad(sig, [
          `${file}: too large (${s2.size} bytes, limit ${MAX_TIMELINE_FILE_BYTES})`,
        ]);
      text = await readFile(path, 'utf8');
      r = parseTimelineFile(text, file);
    }
    if (!r.ok)
      return await bad(
        sig,
        r.errors.map((e) => `${e.path}: ${e.message}`),
      );
    return { sig, entry: { name, status: 'ok', timeline: r.timeline } };
  } catch (e) {
    return unreadable(sig, e);
  }
}

/**
 * Scan `<root>/timelines/` and read every file whose signature changed since `prev` (an
 * unchanged one reuses its entry). A missing folder lists nothing (it is never created: read-only).
 */
export async function scanTimelines(
  root: string,
  prev: TimelineCache,
  log: (msg: string) => void = (m) => console.log(m),
): Promise<TimelineCache> {
  const dir = projectPath(root, TIMELINES_DIR);
  let names: string[];
  try {
    await assertRealInside(root, dir);
    names = timelineNamesFrom(await readdir(dir, { withFileTypes: true }));
  } catch {
    names = []; // missing (or a link out of the project): no timelines
  }
  const next: TimelineCache = new Map();
  for (const name of names) {
    let sig: string | null = null;
    try {
      sig = fileSignature(await stat(timelinePath(root, name)));
    } catch {
      /* gone or unreadable: read below reports it */
    }
    const old = prev.get(name);
    next.set(name, old && sig !== null && old.sig === sig ? old : await readEntry(root, name, log));
  }
  return next;
}

/** The snapshot a cache stands for (entries sorted by name, as `scanTimelines` inserts them). */
export function snapshotFromCache(seq: number, cache: TimelineCache): TimelineSnapshot {
  return { seq, timelines: [...cache.values()].map((v) => v.entry) };
}
