import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { ScriptsApi } from '../shared/preload-api';
import type { ScriptModulesInfo, ScriptsBegin } from '../shared/scripts';

/** SB02: the output window's side of the project scripts loader (main/scripts-ipc.ts). */
export function createScriptsApi(ipc: IpcRenderer): ScriptsApi {
  return {
    begin: (modules: ScriptModulesInfo) =>
      ipc.invoke(CHANNELS.scriptsBegin, {
        active: modules.active,
        inactive: modules.inactive,
      }) as Promise<ScriptsBegin>,
    onChanged: (cb) => {
      const listener = () => cb();
      ipc.on(CHANNELS.scriptsChanged, listener);
      return () => {
        ipc.removeListener(CHANNELS.scriptsChanged, listener);
      };
    },
  };
}
