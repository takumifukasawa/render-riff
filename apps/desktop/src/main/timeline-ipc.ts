import { watch, type FSWatcher } from 'node:fs';
import { app, ipcMain, type BrowserWindow } from 'electron';
import {
  TIMELINES_DIR,
  TIMELINE_FILE_SUFFIX,
  isTimelineName,
  timelineFileName,
} from '@render-riff/timeline';
import { CHANNELS } from '../shared/channels';
import type {
  TimelineCreateOptions,
  TimelineSnapshot,
  TimelineWriteResult,
} from '../shared/timeline-files';
import { guardedHandle } from './ipc-guard';
import { projectPath } from './project-root';
import {
  cacheChanged,
  createTimelineFile,
  isTimelineWatchEvent,
  scanTimelines,
  snapshotFromCache,
  writeTimelineFile,
  type TimelineCache,
  type TimelineCacheEntry,
} from './timeline-files';
import { runWrite, type WriteGate } from './write-gate';

const DEBOUNCE_MS = 100;
/** RB3: how long a quit waits for saves still queued (behind a folder scan). */
const QUIT_WAIT_MS = 5000;

/** The timeline whose file is `path` (project-relative), or null. */
function timelineNameOfPath(path: string): string | null {
  if (!path.startsWith(`${TIMELINES_DIR}/`) || !path.endsWith(TIMELINE_FILE_SUFFIX)) return null;
  const name = path.slice(TIMELINES_DIR.length + 1, -TIMELINE_FILE_SUFFIX.length);
  return isTimelineName(name) ? name : null;
}

/**
 * F2 timeline files IPC (decision 0028 §11, TL07). Main watches `<project>/timelines/` and pushes
 * a full `TimelineSnapshot` to the watched windows (`timeline:snapshot`) whenever a file was
 * added / removed / changed; the editor can also pull the current one (`timeline:get`, e.g. right
 * after it loaded). `root` is main/project.ts `projectRoot()`. TB3 (decision 0029 §3): only the
 * editor window is watched and may read; the output gets its timelines from the editor (the
 * editor's documents, mirrored on the scene's seq series).
 *
 * TB2 (decision 0029 §2): the editor writes through `timeline:save {name, text}` and
 * `timeline:create {name, duration?, displayRate?}` (editor role only). Writes and scans run in
 * one queue; a write puts its signature + entry (with a new `rev`) into the scan cache, so the
 * watcher's echo of it finds nothing changed and pushes nothing. The new snapshot goes to every
 * watched window but the writer; `create` goes to the editor too (it learns the new file like any
 * other).
 *
 * RB3: a save that arrives while quitting (the editor's pagehide flush) may wait behind a folder
 * scan; `will-quit` is held once until the queued writes finished (bounded), then quits again.
 */
export function registerTimelineIpc(
  root: () => string,
  gate: WriteGate,
): {
  watchFor(win: BrowserWindow): void;
} {
  const windows = new Set<BrowserWindow>();
  let cache: TimelineCache = new Map();
  let seq = 0;
  let current: TimelineSnapshot = { seq: 0, timelines: [] };
  let scanning: Promise<void> = Promise.resolve();
  let started = false;
  let timer: NodeJS.Timeout | undefined;
  let watcher: FSWatcher | undefined;
  let watchingFolder = false;
  let disposed = false;
  const writes = new Set<Promise<unknown>>();
  let quitHeld = false;

  /** Scans are serialized; the snapshot is pushed only when something changed (or `force`). */
  const refresh = (force = false): Promise<TimelineSnapshot> => {
    const run = scanning
      .catch(() => {})
      .then(async () => {
        const next = await scanTimelines(root(), cache);
        if (!force && !cacheChanged(cache, next)) return;
        cache = next;
        current = snapshotFromCache(++seq, cache);
        push();
      });
    scanning = run;
    return run.then(() => current);
  };

  const push = (except?: unknown) => {
    for (const w of windows)
      if (!w.isDestroyed() && w.webContents !== except)
        w.webContents.send(CHANNELS.timelineSnapshot, current);
  };

  /** Run a write in the scan queue and record what it wrote as the cache's entry. */
  const queueWrite = (
    run: () => Promise<TimelineCacheEntry>,
    except: unknown,
  ): Promise<TimelineWriteResult> => {
    const done = scanning
      .catch(() => {})
      .then(async () => {
        const w = await run();
        // entries stay sorted by name (snapshotFromCache keeps the insertion order)
        cache = new Map(
          [...new Map(cache).set(w.entry.name, w)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        );
        current = snapshotFromCache(++seq, cache);
        push(except);
        return { rev: w.entry.rev ?? 0 };
      });
    scanning = done.then(
      () => {},
      () => {},
    );
    return done;
  };

  /**
   * RQ1: not inside a Rename / Delete of the Project panel. A save that waited for the rename of its
   * file goes to the new name, and its window is told (it knows the old one).
   */
  const write = (
    name: string,
    run: (name: string) => Promise<TimelineCacheEntry>,
    except: unknown,
    follow = true,
  ): Promise<TimelineWriteResult> => {
    const path = timelineFileName(name);
    const done = runWrite(
      gate,
      path,
      (target) => {
        if (target.path === path) return queueWrite(() => run(name), except);
        const now = timelineNameOfPath(target.path);
        if (now === null)
          throw new Error(`${path} was renamed to ${target.path} meanwhile: not saved`);
        return queueWrite(() => run(now), undefined);
      },
      follow,
    );
    writes.add(done);
    void done.then(
      () => writes.delete(done),
      () => writes.delete(done),
    );
    return done;
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void refresh();
      // the folder may have appeared (watched from the project root before) or been replaced
      if (!watchingFolder || !watcher) arm();
    }, DEBOUNCE_MS);
  };

  /** Watch `timelines/`; while it does not exist, watch the project folder for it to appear. */
  const arm = () => {
    if (disposed) return;
    watcher?.close();
    watcher = undefined;
    const attempt = (dir: string, folder: boolean): boolean => {
      try {
        const w = watch(dir, (_e, filename) => {
          if (!isTimelineWatchEvent(filename === null ? null : String(filename))) return;
          schedule();
        });
        w.on('error', () => {
          w.close();
          if (watcher === w) watcher = undefined;
          schedule();
        });
        watcher = w;
        watchingFolder = folder;
        return true;
      } catch {
        return false;
      }
    };
    if (!attempt(projectPath(root(), TIMELINES_DIR), true)) attempt(root(), false);
  };

  const start = () => {
    if (started) return;
    started = true;
    arm();
    void refresh(true);
  };

  guardedHandle(
    ipcMain,
    CHANNELS.timelineGet,
    async () => {
      start();
      return refresh();
    },
    ['editor'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.timelineSave,
    (e, req: unknown) => {
      const { name, text } = (req ?? {}) as { name?: unknown; text?: unknown };
      if (!isTimelineName(name)) throw new Error('invalid timeline name');
      if (typeof text !== 'string') throw new Error('invalid timeline text');
      start();
      return write(name, (n) => writeTimelineFile(root(), n, text), e.sender);
    },
    ['editor'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.timelineCreate,
    (_e, req: unknown) => {
      const { name, duration, displayRate } = (req ?? {}) as { name?: unknown } & Record<
        string,
        unknown
      >;
      if (!isTimelineName(name)) throw new Error('invalid timeline name');
      const opts = { duration, displayRate } as TimelineCreateOptions;
      start();
      return write(name, (n) => createTimelineFile(root(), n, opts), undefined, false);
    },
    ['editor'],
  );
  app.on('will-quit', (e) => {
    if (writes.size > 0 && !quitHeld) {
      quitHeld = true;
      e.preventDefault();
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((r) => (timer = setTimeout(r, QUIT_WAIT_MS)));
      void Promise.race([Promise.allSettled([...writes]), timeout]).then(() => {
        clearTimeout(timer);
        app.quit();
      });
      return;
    }
    disposed = true;
    clearTimeout(timer);
    watcher?.close();
  });

  return {
    watchFor(win) {
      windows.add(win);
      win.once('closed', () => windows.delete(win));
      start();
    },
  };
}
