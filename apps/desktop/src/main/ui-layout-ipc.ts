import { app, ipcMain } from 'electron';
import { CHANNELS } from '../shared/channels';
import { assertUiLayout, type UiLayoutState } from '../shared/ui-layout';
import { guardedHandle } from './ipc-guard';
import { projectUiLayout, readUiLayout, uiLayoutPath, writeUiLayout } from './ui-layout-file';

/**
 * UI layout persistence IPC (U02): the editor window reads and writes the docking state
 * (`<userData>/ui-layout.json`; the e2e / dev `--user-data-dir` moves it). Editor role only: the
 * output window has no docking. Saves are serialized (overlapping writes cannot interleave).
 * Load: the project's override (`projectUiLayout`, null for now), else the app-wide file.
 */
export function registerUiLayoutIpc(projectFolder: () => string | null): void {
  const path = () => uiLayoutPath(app.getPath('userData'));
  let queue: Promise<unknown> = Promise.resolve();
  guardedHandle(
    ipcMain,
    CHANNELS.uiLayoutLoad,
    async (): Promise<UiLayoutState> => projectUiLayout(projectFolder()) ?? readUiLayout(path()),
    ['editor'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.uiLayoutSave,
    (_e, data: unknown) => {
      assertUiLayout(data);
      const next = queue.then(() => writeUiLayout(path(), data));
      queue = next.catch(() => {});
      return next;
    },
    ['editor'],
  );
}
