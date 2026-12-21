/**
 * Decision 0042 §5: the editor asks main which modules are off (`modules:inactive`) and hears when
 * that changes (`modules:inactive-changed`), so plugin panels and header chips follow the project.
 */
import { ipcMain, type BrowserWindow } from 'electron';
import { CHANNELS } from '../shared/channels';
import { guardedHandle } from './ipc-guard';
import { onModuleGateChange, type ModuleGate } from './module-gate';

export function registerModulesIpc(
  gate: ModuleGate,
  /** Settles once main has read the project's modules (an early ask waits for it). */
  ready: Promise<unknown>,
  editor: () => BrowserWindow | null,
): void {
  guardedHandle(
    ipcMain,
    CHANNELS.modulesInactive,
    async () => {
      await ready;
      return [...gate.inactive];
    },
    ['editor'],
  );
  onModuleGateChange(gate, (inactive) => {
    const w = editor();
    if (w && !w.webContents.isDestroyed())
      w.webContents.send(CHANNELS.modulesInactiveChanged, [...inactive]);
  });
}
