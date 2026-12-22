import { app, ipcMain, type BrowserWindow } from 'electron';
import { CHANNELS } from '../shared/channels';
import { assertSketchLoad, assertSketchName, assertSketchSave } from '../shared/ipc-validation';
import { guardedHandle } from './ipc-guard';
import { projectRoot } from './project';
import { readProjectFunctionFiles } from './project-function-files';
import { readProjectLook, writeProjectLook } from './project-look';
import { listProjectTree } from './project-tree';
import {
  createSketchFiles,
  listSketchFiles,
  loadSketchFiles,
  watchSketchFiles,
  saveSketchFiles,
  disposeSketchFiles,
} from './sketch-files';
import {
  WatchLimits,
  createWatchLimits,
  checkWatchLimits,
  addWatchLimits,
  isWatchedSketchFile,
} from './sketch-watch-limits';

/** Register sketch IPC once at startup; call `watchFor` per window. */
export function registerSketchIpc(): {
  watchFor(win: BrowserWindow): void;
  load(name: string): Promise<string>;
} {
  // PJ01: sketch folders (`<project>/<sketch>/<file>`) and LUTs live in the project folder
  const files = createSketchFiles(projectRoot());
  // Non-default files (the editable functions of T309) are watched from their first load, per
  // sending window; the default file is watched by `watchFor` (window creation).
  const watched = new WeakMap<object, WatchLimits>();
  guardedHandle(
    ipcMain,
    CHANNELS.sketchLoad,
    async (e, name: unknown, file: unknown, fallback: unknown) => {
      assertSketchLoad(name, file, fallback);
      const watching = isWatchedSketchFile(file as string | undefined);
      const seen = watching ? (watched.get(e.sender) ?? createWatchLimits()) : undefined;
      if (seen) {
        watched.set(e.sender, seen);
        checkWatchLimits(seen, name as string, file as string); // reject before touching the disk
      }
      const text = await loadSketchFiles(
        files,
        name as string,
        file as string | undefined,
        fallback as string | undefined,
      );
      if (seen) {
        if (addWatchLimits(seen, name as string, file as string)) {
          const dispose = await watchSketchFiles(
            files,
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
  // G1c: the files of a sketch folder (`vfx.list` reads the effect files of `vfx/`)
  guardedHandle(ipcMain, CHANNELS.sketchList, (_e, name: unknown) => {
    assertSketchName(name);
    return listSketchFiles(files, name);
  });
  guardedHandle(ipcMain, CHANNELS.sketchFunctionFiles, () =>
    readProjectFunctionFiles(projectRoot()),
  );
  guardedHandle(ipcMain, CHANNELS.sketchSave, (_e, name: unknown, text: unknown, file: unknown) => {
    assertSketchSave(name, text, file);
    return saveSketchFiles(files, name as string, text as string, file as string | undefined);
  });
  // U05 Assets panel: the LUTs the grade LUT field can load (no arguments: nothing but the
  // project folder's own `<sketch>/<name>.cube` files can be listed). Editor only.
  // PJ03 Project panel: the project folder's tree (no arguments, read-only, rooted at projectRoot)
  guardedHandle(ipcMain, CHANNELS.projectListTree, () => listProjectTree(projectRoot()), [
    'editor',
  ]);
  guardedHandle(ipcMain, CHANNELS.projectLookGet, () => readProjectLook(projectRoot()), ['editor']);
  guardedHandle(
    ipcMain,
    CHANNELS.projectLookSet,
    (_e, look: unknown) => writeProjectLook(projectRoot(), look),
    ['editor'],
  );
  app.on('will-quit', () => disposeSketchFiles(files));
  return {
    load: (name) => loadSketchFiles(files, name),
    /** One shared OS watcher; every live window gets the change; removed on window close. */
    watchFor(win) {
      const disposed = watchSketchFiles(files, 'default', (change) => {
        if (!win.isDestroyed()) win.webContents.send(CHANNELS.sketchExternalChange, change);
      });
      win.once('closed', () => void disposed.then((dispose) => dispose()));
    },
  };
}
