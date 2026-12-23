import { app, ipcMain } from 'electron';
import { CHANNELS } from '../shared/channels';
import { validUiLayout, type UiLayoutState } from '../shared/ui-layout';
import { guardedHandle } from './ipc-guard';
import { projectUiLayout, readUiLayout, uiLayoutPath, writeUiLayout } from './ui-layout-file';

/**
 * UI layout persistence IPC (U02): the editor window reads and writes the docking state
 * (`<userData>/ui-layout.json`; the e2e / dev `--user-data-dir` moves it). Editor role only: the
 * output window has no docking (role-checked per channel: main/editor-ipc-roles.test.ts). Saves
 * write the normalised state (`validUiLayout`, never the raw payload) and are serialized
 * (overlapping writes cannot interleave).
 * Load: the project's override (`projectUiLayout`, null for now), else the app-wide file, read
 * after the queued writes (CS03: a reload flushes its save on pagehide and the new page loads at
 * once; reading before that write landed restored the previous layout).
 * Quit (MD1): main/index.ts asks the editor for its pending save, then waits for `settled`.
 */
export function registerUiLayoutIpc(projectFolder: () => string | null): {
  /** Resolves when every save received so far was written (or failed). */
  settled: () => Promise<unknown>;
} {
  const path = () => uiLayoutPath(app.getPath('userData'));
  let queue: Promise<unknown> = Promise.resolve();
  guardedHandle(
    ipcMain,
    CHANNELS.uiLayoutLoad,
    (): Promise<UiLayoutState> =>
      queue.then(() => projectUiLayout(projectFolder()) ?? readUiLayout(path())),
    ['editor'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.uiLayoutSave,
    (_e, data: unknown) => {
      const state = validUiLayout(data); // throws before the disk is touched
      const next = queue.then(() => writeUiLayout(path(), state));
      queue = next.catch(() => {});
      return next;
    },
    ['editor'],
  );
  return { settled: () => queue };
}
