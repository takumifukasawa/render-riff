import { watch, type FSWatcher } from 'node:fs';
import { app, ipcMain, protocol, type BrowserWindow } from 'electron';
import { AUDIO_DIR, AUDIO_SCHEME, type AudioSnapshot } from '../shared/audio-files';
import { CHANNELS } from '../shared/channels';
import { importAudioFiles, isAudioWatchEvent, scanAudio, serveAudio } from './audio-files';
import { guardedHandle } from './ipc-guard';
import { projectPath } from './project-root';

const DEBOUNCE_MS = 150;

/** Must run before `app.whenReady()` (Electron refuses a later registration). */
export function registerAudioScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: AUDIO_SCHEME,
      privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true },
    },
  ]);
}

const sameFiles = (a: AudioSnapshot, b: Omit<AudioSnapshot, 'seq'>): boolean =>
  a.truncated === b.truncated &&
  a.files.length === b.files.length &&
  a.files.every((f, i) => {
    const g = b.files[i]!;
    return f.file === g.file && f.bytes === g.bytes && f.mtimeMs === g.mtimeMs;
  });

/**
 * CA2 (decision 0037 §2.1): main lists and watches `<project>/audio/` and pushes a full
 * `AudioSnapshot` to the watched windows (editor; CA4: output) when it changed; `audio:get` pulls the current
 * one; `audio:import` copies OS files in. The bytes are served over `rr-audio:` (audio-files.ts
 * checks every path). `list()` is the scan the external API's `project.listAudio` answers with.
 */
export function registerAudioIpc(root: () => string): {
  watchFor(win: BrowserWindow): void;
  list(): Promise<AudioSnapshot>;
} {
  const windows = new Set<BrowserWindow>();
  let current: AudioSnapshot = { seq: 0, files: [], truncated: false };
  let scanning: Promise<unknown> = Promise.resolve();
  let started = false;
  let timer: NodeJS.Timeout | undefined;
  let watcher: FSWatcher | undefined;
  let watchingFolder = false;
  let disposed = false;

  const push = () => {
    for (const w of windows)
      if (!w.isDestroyed()) w.webContents.send(CHANNELS.audioSnapshot, current);
  };

  /** Scans are serialized; the snapshot is pushed only when the listing changed. */
  const refresh = (): Promise<AudioSnapshot> => {
    const run = scanning
      .catch(() => {})
      .then(async () => {
        const next = await scanAudio(root());
        if (current.seq > 0 && sameFiles(current, next)) return;
        current = { seq: current.seq + 1, ...next };
        push();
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

  /** Watch `audio/`; while it does not exist, watch the project folder for it to appear. */
  const arm = () => {
    if (disposed) return;
    watcher?.close();
    watcher = undefined;
    const attempt = (dir: string, folder: boolean): boolean => {
      try {
        const w = watch(dir, { recursive: folder }, (_e, filename) => {
          if (
            folder
              ? !isAudioWatchEvent(filename === null ? null : String(filename))
              : filename !== AUDIO_DIR
          )
            return;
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
    if (!attempt(projectPath(root(), AUDIO_DIR), true)) attempt(root(), false);
  };

  const start = () => {
    if (started) return;
    started = true;
    arm();
    void refresh();
  };

  void app.whenReady().then(() => {
    protocol.handle(AUDIO_SCHEME, async (req) => {
      const r = await serveAudio(root(), req.url);
      if (r.status !== 200) console.log(`[audio] ${req.url}: ${r.status} ${String(r.body)}`);
      return new Response(r.body as BodyInit, {
        status: r.status,
        headers: {
          'content-type': r.contentType,
          'access-control-allow-origin': '*',
          'cache-control': 'no-store',
        },
      });
    });
  });
  guardedHandle(
    ipcMain,
    CHANNELS.audioGet,
    async () => {
      start();
      return refresh();
    },
    ['editor', 'output'], // CA4: the output's audio clock needs the mtimes (its cache key)
  );
  guardedHandle(
    ipcMain,
    CHANNELS.audioImport,
    async (_e, paths: unknown) => {
      start();
      const r = await importAudioFiles(root(), paths);
      if (r.ok && r.imported.length > 0) void refresh();
      return r;
    },
    ['editor'],
  );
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
    list() {
      start();
      return refresh();
    },
  };
}
