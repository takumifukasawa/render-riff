/**
 * Decision 0042 §5: the editor asks main which modules are off (`modules:inactive`) and hears when
 * that changes (`modules:inactive-changed`), so plugin panels and header chips follow the project.
 * F5-6: the Inspector's Modules switches list (`modules:list`) and switch (`modules:set`) a plugin
 * (main/project-modules.ts writes project.json, then the gate).
 */
import { ipcMain, type BrowserWindow } from 'electron';
import { CHANNELS } from '../shared/channels';
import { guardedHandle } from './ipc-guard';
import { onModuleGateChange, type ModuleGate } from './module-gate';
import { listProjectModules, setProjectModule } from './project-modules';

export function registerModulesIpc(
  gate: ModuleGate,
  /** Settles once main has read the project's modules (an early ask waits for it). */
  ready: Promise<unknown>,
  editor: () => BrowserWindow | null,
  /** The open project's folder (F5-6: where project.json is read and written). */
  root: () => string,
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
  guardedHandle(ipcMain, CHANNELS.modulesList, () => listProjectModules(root()), ['editor']);
  guardedHandle(
    ipcMain,
    CHANNELS.modulesSet,
    async (_e, name: unknown, enabled: unknown) => {
      if (typeof name !== 'string' || typeof enabled !== 'boolean')
        throw new Error('modules:set takes (name: string, enabled: boolean)');
      await ready; // the first read must not land after (and overwrite) this write's gate update
      return setProjectModule(root(), gate, name, enabled);
    },
    ['editor'],
  );
  onModuleGateChange(gate, (inactive) => {
    const w = editor();
    if (w && !w.webContents.isDestroyed())
      w.webContents.send(CHANNELS.modulesInactiveChanged, [...inactive]);
  });
}
