import { app, ipcMain, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import { CHANNELS } from '../shared/channels';
import { assertSketchName, assertSketchSave } from '../shared/ipc-validation';
import { guardedHandle } from './ipc-guard';
import { SketchFiles } from './sketch-files';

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
  guardedHandle(ipcMain, CHANNELS.sketchLoad, (_e, name: unknown) => {
    assertSketchName(name);
    return files.load(name);
  });
  guardedHandle(ipcMain, CHANNELS.sketchSave, (_e, name: unknown, text: unknown) => {
    assertSketchSave(name, text);
    return files.save(name as string, text as string);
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
