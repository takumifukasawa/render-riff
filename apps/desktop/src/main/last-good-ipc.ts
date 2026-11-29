import { app, ipcMain } from 'electron';
import { CHANNELS } from '../shared/channels';
import { cleanLastGood } from '../shared/last-good';
import { guardedHandle } from './ipc-guard';
import { lastGoodFile, readLastGood, writeLastGood } from './last-good-file';

/**
 * Last-good persistence IPC (T410): `<userData>/last-good/<key of the project root>.json` (RV01:
 * per project, so a switch never restores another project's sources; the e2e / dev
 * `--user-data-dir` moves it). Saves are serialized, so overlapping applies cannot interleave
 * their temp files.
 */
export function registerLastGoodIpc(root: () => string): void {
  const path = () => lastGoodFile(app.getPath('userData'), root());
  let queue: Promise<unknown> = Promise.resolve();
  // the output window owns last-good (the editor is protocol messages only)
  guardedHandle(ipcMain, CHANNELS.lastGoodLoad, async () => readLastGood(await path()), ['output']);
  guardedHandle(
    ipcMain,
    CHANNELS.lastGoodSave,
    (_e, data: unknown) => {
      const doc = cleanLastGood(data); // R411: what was validated is what is written
      const next = queue.then(async () => writeLastGood(await path(), doc));
      queue = next.catch(() => {});
      return next;
    },
    ['output'],
  );
}
