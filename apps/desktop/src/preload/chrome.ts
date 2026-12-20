import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { AppMenuModel } from '../shared/app-menu';
import type { ChromeApi } from '../shared/preload-api';

/** UI04: the editor's designed title bar (Windows / Linux): caption buttons and the in-window menu. */
export function createChromeApi(ipc: IpcRenderer): ChromeApi {
  return {
    minimize: () => ipc.invoke(CHANNELS.chromeMinimize) as Promise<void>,
    toggleMaximize: () => ipc.invoke(CHANNELS.chromeToggleMaximize) as Promise<void>,
    close: () => ipc.invoke(CHANNELS.chromeClose) as Promise<void>,
    isMaximized: () => ipc.invoke(CHANNELS.chromeIsMaximized) as Promise<boolean>,
    menuModel: () => ipc.invoke(CHANNELS.chromeMenuModel) as Promise<AppMenuModel>,
    runMenu: (path) => ipc.invoke(CHANNELS.chromeMenuRun, path) as Promise<boolean>,
    onMaximizedChanged: (cb) => {
      const listener = (_e: unknown, v: unknown) => {
        if (typeof v === 'boolean') cb(v);
      };
      ipc.on(CHANNELS.chromeMaximizedChanged, listener);
      return () => {
        ipc.removeListener(CHANNELS.chromeMaximizedChanged, listener);
      };
    },
  };
}
