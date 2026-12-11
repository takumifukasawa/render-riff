import { watch, type FSWatcher } from 'node:fs';
import { app, ipcMain, type BrowserWindow } from 'electron';
import { TIMELINES_DIR } from '@render-riff/timeline';
import { CHANNELS } from '../shared/channels';
import type { TimelineSnapshot } from '../shared/timeline-files';
import { guardedHandle } from './ipc-guard';
import { projectPath } from './project-root';
import {
  cacheChanged,
  isTimelineWatchEvent,
  scanTimelines,
  snapshotFromCache,
  type TimelineCache,
} from './timeline-files';

const DEBOUNCE_MS = 100;

/**
 * F2 timeline files IPC (decision 0028 §11, TL07; read-only). Main watches
 * `<project>/timelines/` and pushes a full `TimelineSnapshot` to the output and the editor window
 * (`timeline:snapshot`) whenever a file was added / removed / changed; either window can also pull
 * the current one (`timeline:get`, e.g. right after it loaded). No channel writes a timeline file.
 * `root` is main/project.ts `projectRoot()`.
 */
export function registerTimelineIpc(root: () => string): {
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

  /** Scans are serialized; the snapshot is pushed only when something changed (or `force`). */
  const refresh = (force = false): Promise<TimelineSnapshot> => {
    const run = scanning
      .catch(() => {})
      .then(async () => {
        const next = await scanTimelines(root(), cache);
        if (!force && !cacheChanged(cache, next)) return;
        cache = next;
        current = snapshotFromCache(++seq, cache);
        for (const w of windows)
          if (!w.isDestroyed()) w.webContents.send(CHANNELS.timelineSnapshot, current);
      });
    scanning = run;
    return run.then(() => current);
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

  guardedHandle(ipcMain, CHANNELS.timelineGet, async () => {
    start();
    return refresh();
  });
  app.on('will-quit', () => {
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
