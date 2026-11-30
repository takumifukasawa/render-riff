import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { ProjectApi, ProjectFilesApi } from '../shared/preload-api';
import type {
  ProjectFileResult,
  ProjectRefsResult,
  ProjectTrashResult,
} from '../shared/project-files';
import type { ProjectRenameResult } from '../shared/project-rename-refs';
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
    files: createProjectFilesApi(ipc),
  };
}

/** PB02: the Project panel's file operations (editor only; main checks the role and every path). */
export function createProjectFilesApi(ipc: IpcRenderer): ProjectFilesApi {
  type R = Promise<ProjectFileResult>;
  return {
    newFolder: (parent) => ipc.invoke(CHANNELS.projectFilesNewFolder, parent) as R,
    newShader: (parent) => ipc.invoke(CHANNELS.projectFilesNewShader, parent) as R,
    rename: (path, name, functions) =>
      ipc.invoke(
        CHANNELS.projectFilesRename,
        path,
        name,
        functions,
      ) as Promise<ProjectRenameResult>,
    trash: (paths) => ipc.invoke(CHANNELS.projectFilesTrash, paths) as Promise<ProjectTrashResult>,
    reveal: (target) => ipc.invoke(CHANNELS.projectFilesReveal, target) as R,
    copyPath: (target, absolute) =>
      ipc.invoke(CHANNELS.projectFilesCopyPath, target, absolute) as R,
    references: () => ipc.invoke(CHANNELS.projectFilesReferences) as Promise<ProjectRefsResult>,
  };
}
