import { app, ipcMain } from 'electron';
import { CHANNELS } from '../shared/channels';
import { cleanLastGood } from '../shared/last-good';
import { guardedHandle } from './ipc-guard';
import { lastGoodPath, readLastGood, writeLastGood } from './last-good-file';

/**
 * Last-good persistence IPC (T410): `<userData>/last-good.json` (the e2e / dev `--user-data-dir`
 * moves it). Saves are serialized, so overlapping applies cannot interleave their temp files.
 */
export function registerLastGoodIpc(): void {
  const path = () => lastGoodPath(app.getPath('userData'));
  let queue: Promise<unknown> = Promise.resolve();
  // the output window owns last-good (the editor is protocol messages only)
  guardedHandle(ipcMain, CHANNELS.lastGoodLoad, () => readLastGood(path()), ['output']);
  guardedHandle(
    ipcMain,
    CHANNELS.lastGoodSave,
    (_e, data: unknown) => {
      const doc = cleanLastGood(data); // R411: what was validated is what is written
      const next = queue.then(() => writeLastGood(path(), doc));
      queue = next.catch(() => {});
      return next;
    },
    ['output'],
  );
}
