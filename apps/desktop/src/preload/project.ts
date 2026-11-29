import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { ProjectApi } from '../shared/preload-api';
import {
  isRecentProjectList,
  type ProjectImportAnswer,
  type ProjectInfo,
  type RecentProject,
} from '../shared/project-switch';

/** PJ02: which project is open and how to switch (editor only; main checks the role too). */
export function createProjectApi(ipc: IpcRenderer): ProjectApi {
  return {
    info: () => ipc.invoke(CHANNELS.projectInfo) as Promise<ProjectInfo>,
    recent: () => ipc.invoke(CHANNELS.projectRecent) as Promise<RecentProject[]>,
    choose: (kind) => ipc.invoke(CHANNELS.projectChoose, kind) as Promise<string | null>,
    chooseImport: () => ipc.invoke(CHANNELS.projectChooseImport) as Promise<ProjectImportAnswer>,
    switchTo: (target) => ipc.invoke(CHANNELS.projectSwitch, target) as Promise<void>,
    clearRecent: () => ipc.invoke(CHANNELS.projectClearRecent) as Promise<RecentProject[]>,
    removeRecent: (path) =>
      ipc.invoke(CHANNELS.projectRemoveRecent, path) as Promise<RecentProject[]>,
    onRecentChanged: (cb) => {
      const listener = (_e: unknown, list: unknown) => {
        if (isRecentProjectList(list)) cb(list);
      };
      ipc.on(CHANNELS.projectRecentChanged, listener);
      return () => {
        ipc.removeListener(CHANNELS.projectRecentChanged, listener);
      };
    },
  };
}
