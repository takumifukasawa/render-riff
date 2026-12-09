import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { ScriptsApi } from '../shared/preload-api';
import type { ScriptModulesInfo, ScriptsBegin } from '../shared/scripts';
import type { ScriptOpenResult, ScriptToolsApi, ScriptsMainStatus } from '../shared/script-tools';
import type { ScriptLoadPurpose, ScriptTrustApi, ScriptTrustAsk } from '../shared/script-safety';

/** SB02: the output window's side of the project scripts loader (main/scripts-ipc.ts). */
export function createScriptsApi(ipc: IpcRenderer): ScriptsApi {
  return {
    begin: (modules: ScriptModulesInfo, purpose: ScriptLoadPurpose = 'schema') =>
      ipc.invoke(
        CHANNELS.scriptsBegin,
        { active: modules.active, inactive: modules.inactive },
        purpose,
      ) as Promise<ScriptsBegin>,
    moduleConfig: () => ipc.invoke(CHANNELS.scriptsModuleConfig),
    heartbeat: (live: boolean) => ipc.send(CHANNELS.scriptsHeartbeat, { live: live === true }),
    trustAsking: async () => (await ipc.invoke(CHANNELS.scriptsTrustPending)) !== null,
    onChanged: (cb) => {
      const listener = () => cb();
      ipc.on(CHANNELS.scriptsChanged, listener);
      return () => {
        ipc.removeListener(CHANNELS.scriptsChanged, listener);
      };
    },
  };
}

/** SB05: the editor's side of the scripts' trust prompt (main/scripts-ipc.ts). */
export function createScriptTrustApi(ipc: IpcRenderer): ScriptTrustApi {
  return {
    pending: () => ipc.invoke(CHANNELS.scriptsTrustPending) as Promise<ScriptTrustAsk | null>,
    onAsk: (cb) => {
      const listener = (_e: unknown, ask: ScriptTrustAsk) => cb(ask);
      ipc.on(CHANNELS.scriptsTrustAsk, listener);
      return () => {
        ipc.removeListener(CHANNELS.scriptsTrustAsk, listener);
      };
    },
    onSettled: (cb) => {
      const listener = (_e: unknown, id: unknown) => {
        if (typeof id === 'number') cb(id);
      };
      ipc.on(CHANNELS.scriptsTrustSettled, listener);
      return () => {
        ipc.removeListener(CHANNELS.scriptsTrustSettled, listener);
      };
    },
    answer: (a) =>
      ipc.invoke(CHANNELS.scriptsTrustAnswer, {
        id: a.id,
        allow: a.allow,
        remember: a.remember,
      }) as Promise<void>,
  };
}

/** SB06: the editor's `scripts.status` (main's half) and "Open in editor" (main/scripts-ipc.ts). */
export function createScriptToolsApi(ipc: IpcRenderer): ScriptToolsApi {
  return {
    status: () => ipc.invoke(CHANNELS.scriptsStatus) as Promise<ScriptsMainStatus>,
    open: (file) => ipc.invoke(CHANNELS.scriptsOpen, { file }) as Promise<ScriptOpenResult>,
  };
}
