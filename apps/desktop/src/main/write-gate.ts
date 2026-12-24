/**
 * RQ1: keeps the app's own saves (sketch-files.ts, scene-save.ts, timeline-ipc.ts) out of a Rename /
 * Delete of the Project panel (project-files.ts), which read, move and rewrite the same files.
 *
 * - A save runs through `runWrite`. Saves never wait for each other here (each writer keeps its own
 *   queue per file); one that is asked while an operation holds its path waits for the end of it.
 * - An operation runs in `holdWrites`: it waits for the saves already under way, then runs alone.
 *   A Rename holds every path: which files it rewrites is only known once it has read them all
 *   (some ms; the scan of the scenes gives up after `SCAN_DEADLINE_MS`). A Delete holds only what
 *   it deletes: the OS trash can take longer.
 * - A save that waited follows the rename: it gets the path its file has now and `renamed`, for the
 *   references in its text (rename-queued.ts). One whose file went to the trash is refused.
 *
 * Lock order: the open-scene queue (project-files-open-scene.ts), then this gate, then a file's own
 * queue / the project.json lock. Nothing under the gate may take the open-scene queue or save.
 * Plain data + functions.
 */
import { isWithin } from '../shared/project-files';
import { renamedPath, type RenamedItem } from '../shared/project-rename-refs';

export type ProjectChange =
  { kind: 'renamed'; item: RenamedItem } | { kind: 'trashed'; path: string };

type Covers = (path: string) => boolean;

export type WriteGate = {
  /** The saves under way. */
  readonly running: Set<{ path: string; done: Promise<unknown> }>;
  hold: Covers | null;
  /** `changes.length` when the hold began. */
  holdMark: number;
  /** The starts of the saves that wait for the hold, in the order they were asked. */
  waiting: (() => void)[];
  /** What the operations of this run did, oldest first (one entry a rename / deleted item). */
  readonly changes: ProjectChange[];
  /** The operations, one after the other. */
  chain: Promise<unknown>;
};

export const createWriteGate = (): WriteGate => ({
  running: new Set(),
  hold: null,
  holdMark: 0,
  waiting: [],
  changes: [],
  chain: Promise.resolve(),
});

/**
 * The changes a caller does not know of yet start here. During an operation that is its beginning:
 * the windows hear of a rename only when it ended.
 */
export const changeMark = (gate: WriteGate): number =>
  gate.hold ? gate.holdMark : gate.changes.length;

/** Where a save goes: its path now, and the rename it waited for (null: none). */
export type WriteTarget = { path: string; renamed: RenamedItem | null };

/** The disks of macOS / Windows ignore case. */
const within = (path: string, folder: string) => isWithin(path.toLowerCase(), folder.toLowerCase());

/** The target of a save to `path` asked before `changes` happened; throws when it has none. */
function targetAfter(path: string, changes: readonly ProjectChange[]): WriteTarget {
  const target: WriteTarget = { path, renamed: null };
  for (const c of changes) {
    if (c.kind === 'trashed') {
      if (within(target.path, c.path))
        throw new Error(`${target.path} was moved to the trash meanwhile: not saved`);
      continue;
    }
    const { from, to } = c.item;
    const moved = renamedPath(target.path, c.item);
    if (moved === null && within(target.path, to) && !within(target.path, from))
      throw new Error(`${from} was renamed to ${to} meanwhile: ${target.path} was not saved`);
    target.path = moved ?? target.path;
    target.renamed = c.item;
  }
  return target;
}

/**
 * Run a save of the project-relative `path`: at once (`start` is called before this returns), or
 * after the operation that holds the path. `follow: false` is for a save that only ever makes a new
 * file: it keeps the path it was asked for.
 */
export function runWrite<T>(
  gate: WriteGate,
  path: string,
  start: (target: WriteTarget) => Promise<T>,
  follow = true,
): Promise<T> {
  const since = changeMark(gate);
  return new Promise<T>((resolve, reject) => {
    const go = () => {
      try {
        const target = follow
          ? targetAfter(path, gate.changes.slice(since))
          : { path, renamed: null };
        const done = start(target);
        const entry = { path: target.path, done };
        gate.running.add(entry);
        const end = () => gate.running.delete(entry);
        done.then(end, end);
        resolve(done);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    };
    if (gate.hold?.(path)) gate.waiting.push(go);
    else go();
  });
}

/**
 * Run an operation while no save to a covered path runs. `changed` records what it did, right
 * after it is on disk, so the saves that wait know it also when a later step throws.
 */
export function holdWrites<T>(
  gate: WriteGate,
  covers: Covers,
  operation: (changed: (c: ProjectChange) => void) => Promise<T>,
): Promise<T> {
  const run = gate.chain.then(async () => {
    gate.hold = covers;
    gate.holdMark = gate.changes.length;
    try {
      await Promise.allSettled([...gate.running].filter((r) => covers(r.path)).map((r) => r.done));
      return await operation((c) => gate.changes.push(c));
    } finally {
      gate.hold = null;
      for (const go of gate.waiting.splice(0)) go();
    }
  });
  gate.chain = run.catch(() => undefined);
  return run;
}

/** Everything (a Rename). */
export const allPaths: Covers = () => true;

/** The items themselves and what is in them (a Delete). */
export const pathsIn =
  (items: readonly string[]): Covers =>
  (path) =>
    items.some((i) => within(path, i));

/** Whether an operation since `since` (`changeMark`) took the file `path` away. */
export const goneSince = (gate: WriteGate, since: number, path: string): boolean =>
  gate.changes.slice(since).some((c) => within(path, c.kind === 'renamed' ? c.item.from : c.path));
