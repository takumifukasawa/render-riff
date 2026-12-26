import { app, ipcMain, type BrowserWindow, type WebContents } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { FolderNews } from '../shared/preload-api';
import {
  assertSketchLoad,
  assertSketchName,
  assertSketchReplace,
  assertSketchSave,
} from '../shared/ipc-validation';
import {
  assertWatchedFolder,
  createFolderWatch,
  disposeFolderWatch,
  listFolderWatch,
  type FolderWatch,
} from './folder-watch';
import { guardedHandle } from './ipc-guard';
import { projectRoot } from './project';
import { readProjectFunctionFiles } from './project-function-files';
import { readProjectLook, writeProjectLook } from './project-look';
import { listProjectTree } from './project-tree';
import {
  createSketchFiles,
  listSketchFiles,
  loadSketchFiles,
  replaceSketchFiles,
  watchSketchFiles,
  saveSketchFiles,
  disposeSketchFiles,
} from './sketch-files';
import {
  WatchLimits,
  createWatchLimits,
  checkWatchLimits,
  addFolderWatchLimits,
  addWatchLimits,
  removeFolderWatchLimits,
  isWatchedSketchFile,
} from './sketch-watch-limits';
import { registerTextureIpc } from './texture-ipc';
import type { WriteGate } from './write-gate';

/** What one window watches. */
type WindowWatches = {
  readonly limits: WatchLimits;
  /** `<name>/<file>` -> the end of its watch. */
  readonly files: Map<string, () => void>;
  readonly folders: Map<string, FolderWatch>;
};

/** Register sketch IPC once at startup; call `watchFor` per window. */
export function registerSketchIpc(gate: WriteGate): {
  watchFor(win: BrowserWindow): void;
  load(name: string): Promise<string>;
} {
  // PJ01: sketch folders (`<project>/<sketch>/<file>`) and LUTs live in the project folder
  const files = createSketchFiles(projectRoot(), undefined, gate);
  registerTextureIpc(files); // M4T: `textures/`, read as bytes
  // Non-default files (the editable functions of T309) are watched from their first load, per
  // sending window; the default file is watched by `watchFor` (window creation).
  const watched = new WeakMap<object, WindowWatches>();
  const live = new Set<WindowWatches>();
  /** Counts the folder changes sent, over all watches (the preload orders them by it). */
  let folderSeq = 0;
  const watchesOf = (sender: WebContents): WindowWatches => {
    let w = watched.get(sender);
    if (w) return w;
    const made: WindowWatches = {
      limits: createWatchLimits(),
      files: new Map(),
      folders: new Map(),
    };
    w = made;
    watched.set(sender, made);
    live.add(made);
    sender.once('destroyed', () => {
      for (const dispose of made.files.values()) dispose();
      for (const f of made.folders.values()) disposeFolderWatch(f);
      live.delete(made);
    });
    return w;
  };
  guardedHandle(
    ipcMain,
    CHANNELS.sketchLoad,
    async (e, name: unknown, file: unknown, fallback: unknown) => {
      assertSketchLoad(name, file, fallback);
      const watching = isWatchedSketchFile(file as string | undefined);
      const seen = watching ? watchesOf(e.sender) : undefined;
      // reject before touching the disk
      if (seen) checkWatchLimits(seen.limits, name as string, file as string);
      const text = await loadSketchFiles(
        files,
        name as string,
        file as string | undefined,
        fallback as string | undefined,
      );
      if (seen) {
        if (addWatchLimits(seen.limits, name as string, file as string)) {
          const dispose = await watchSketchFiles(
            files,
            name as string,
            (change) => {
              if (!e.sender.isDestroyed()) e.sender.send(CHANNELS.sketchExternalChange, change);
            },
            file as string,
          );
          const key = `${name as string}/${file as string}`;
          // the window closed, or watches the whole folder now
          if (e.sender.isDestroyed() || !seen.limits.pairs.has(key)) dispose();
          else seen.files.set(key, dispose);
        }
      }
      return text;
    },
  );
  // G5P3a: one watch per folder and window; asked again (a second listener, a reloaded page) it
  // answers with the files of now. `seq` = the last change the answer includes.
  guardedHandle(ipcMain, CHANNELS.sketchWatchFolder, async (e, folder: unknown) => {
    assertWatchedFolder(folder);
    const { sender } = e;
    const w = watchesOf(sender);
    let f = w.folders.get(folder);
    if (!f) {
      for (const key of addFolderWatchLimits(w.limits, folder)) {
        w.files.get(key)?.();
        w.files.delete(key);
      }
      const send = (m: FolderNews) => {
        const seq = ++folderSeq;
        if (!sender.isDestroyed()) sender.send(CHANNELS.sketchFolderChange, { seq, ...m });
      };
      f = createFolderWatch(
        files,
        folder,
        (change) => send({ change }),
        (misnamed) => send({ folder, misnamed }),
      );
      w.folders.set(folder, f);
    }
    try {
      const watch = f;
      return await listFolderWatch(watch, (list) => ({
        seq: folderSeq,
        files: list,
        misnamed: watch.misnamed,
      }));
    } catch (err) {
      if (!f.listed) endFolder(w, folder, f);
      throw err;
    }
  });
  const endFolder = (w: WindowWatches, folder: string, f: FolderWatch) => {
    disposeFolderWatch(f);
    if (w.folders.get(folder) !== f) return;
    w.folders.delete(folder);
    removeFolderWatchLimits(w.limits, folder);
  };
  guardedHandle(ipcMain, CHANNELS.sketchUnwatchFolder, (e, folder: unknown) => {
    assertWatchedFolder(folder);
    const w = watched.get(e.sender);
    const f = w?.folders.get(folder);
    if (w && f) endFolder(w, folder, f);
  });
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
  guardedHandle(
    ipcMain,
    CHANNELS.sketchReplace,
    (_e, name: unknown, file: unknown, text: unknown, expected: unknown) => {
      assertSketchReplace(name, file, text, expected);
      return replaceSketchFiles(
        files,
        name as string,
        file as string,
        text as string,
        expected as string | null,
      );
    },
  );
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
  app.on('will-quit', () => {
    for (const w of live) for (const f of w.folders.values()) disposeFolderWatch(f);
    disposeSketchFiles(files);
  });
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
