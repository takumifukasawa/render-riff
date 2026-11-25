import { app, ipcMain, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import { CHANNELS } from '../shared/channels';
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
  ipcMain.handle(CHANNELS.sketchLoad, (_e, name: string) => files.load(name));
  ipcMain.handle(CHANNELS.sketchSave, (_e, name: string, text: string) => files.save(name, text));
  app.on('will-quit', () => files.dispose());
  return {
    load: (name) => files.load(name),
    watchFor(win) {
      void files.watch('default', (change) => {
        if (!win.isDestroyed()) win.webContents.send(CHANNELS.sketchExternalChange, change);
      });
    },
  };
}
