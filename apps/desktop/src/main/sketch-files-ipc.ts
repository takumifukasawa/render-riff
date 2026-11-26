import { app, ipcMain, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import { CHANNELS } from '../shared/channels';
import { assertSketchLoad, assertSketchSave } from '../shared/ipc-validation';
import { guardedHandle } from './ipc-guard';
import { SKETCH_FILE, SketchFiles } from './sketch-files';
import { WatchLimits } from './sketch-watch-limits';

/** Dev: `<repo>/sketches` (app path is apps/desktop). Packaged: userData. */
function sketchRoot(): string {
  return app.isPackaged
    ? join(app.getPath('userData'), 'sketches')
    : join(app.getAppPath(), '..', '..', 'sketches');
}

/** Register sketch IPC once at startup; call `watchFor` per window. */
export function registerSketchIpc(): {
  watchFor(win: BrowserWindow): void;
  load(name: string): Promise<string>;
} {
  const files = new SketchFiles(sketchRoot());
  // Non-default files (the editable functions of T309) are watched from their first load, per
  // sending window; the default file is watched by `watchFor` (window creation).
  const watched = new WeakMap<object, WatchLimits>();
  guardedHandle(
    ipcMain,
    CHANNELS.sketchLoad,
    async (e, name: unknown, file: unknown, fallback: unknown) => {
      assertSketchLoad(name, file, fallback);
      const watching = file !== undefined && file !== SKETCH_FILE;
      const seen = watching ? (watched.get(e.sender) ?? new WatchLimits()) : undefined;
      if (seen) {
        watched.set(e.sender, seen);
        seen.check(name as string, file as string); // reject before touching the disk
      }
      const text = await files.load(
        name as string,
        file as string | undefined,
        fallback as string | undefined,
      );
      if (seen) {
        if (seen.add(name as string, file as string)) {
          const dispose = await files.watch(
            name as string,
            (change) => {
              if (!e.sender.isDestroyed()) e.sender.send(CHANNELS.sketchExternalChange, change);
            },
            file as string,
          );
          e.sender.once('destroyed', dispose);
        }
      }
      return text;
    },
  );
  guardedHandle(ipcMain, CHANNELS.sketchSave, (_e, name: unknown, text: unknown, file: unknown) => {
    assertSketchSave(name, text, file);
    return files.save(name as string, text as string, file as string | undefined);
  });
  app.on('will-quit', () => files.dispose());
  return {
    load: (name) => files.load(name),
    /** One shared OS watcher; every live window gets the change; removed on window close. */
    watchFor(win) {
      const disposed = files.watch('default', (change) => {
        if (!win.isDestroyed()) win.webContents.send(CHANNELS.sketchExternalChange, change);
      });
      win.once('closed', () => void disposed.then((dispose) => dispose()));
    },
  };
}
