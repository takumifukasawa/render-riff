/**
 * M4T: the project's images for the windows (texture-files.ts): `textures:get` answers with the
 * files and starts the watch, every later change is pushed to the windows that asked, and
 * `textures:read` gives the bytes of one. M4U: `textures:import` copies files of the OS in.
 */
import { app, ipcMain, type WebContents } from 'electron';
import { CHANNELS } from '../shared/channels';
import { guardedHandle } from './ipc-guard';
import type { SketchFiles } from './sketch-files';
import {
  assertTextureFile,
  createTextureWatch,
  disposeTextureWatch,
  lookAtTextures,
  readTextureFile,
  scheduleTextures,
} from './texture-files';
import { importTextureFiles } from './texture-import';

/** `files`: the project folder, and the other OS watches of it (one opened here makes them look again). */
export function registerTextureIpc(files: SketchFiles): void {
  const windows = new Set<WebContents>();
  const look = () => scheduleTextures(watch);
  const watch = createTextureWatch(
    files.root,
    (s) => {
      for (const w of windows) if (!w.isDestroyed()) w.send(CHANNELS.texturesSnapshot, s);
    },
    () => {
      for (const f of files.rewatched) if (f !== look) f();
    },
  );
  guardedHandle(ipcMain, CHANNELS.texturesGet, ({ sender }) => {
    files.rewatched.add(look);
    if (!windows.has(sender)) {
      windows.add(sender);
      sender.once('destroyed', () => windows.delete(sender));
    }
    return lookAtTextures(watch);
  });
  guardedHandle(ipcMain, CHANNELS.texturesRead, (_e, file: unknown) => {
    assertTextureFile(file);
    return readTextureFile(files.root, file);
  });
  guardedHandle(
    ipcMain,
    CHANNELS.texturesImport,
    async (_e, paths: unknown) => {
      const r = await importTextureFiles(files.root, paths);
      if (r.ok && r.imported.length > 0) look();
      return r;
    },
    ['editor'],
  );
  app.on('will-quit', () => {
    files.rewatched.delete(look);
    disposeTextureWatch(watch);
  });
}
