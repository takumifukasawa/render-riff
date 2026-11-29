import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type {
  AssetsApi,
  LutFileInfo,
  SceneApi,
  SceneLoadResult,
  UiLayoutApi,
} from '../shared/preload-api';
import type { ProjectTreeListing } from '../shared/project-tree';
import type { UiLayoutState } from '../shared/ui-layout';

export function createUiLayoutApi(ipc: IpcRenderer): UiLayoutApi {
  return {
    load: () => ipc.invoke(CHANNELS.uiLayoutLoad) as Promise<UiLayoutState>,
    save: (state) => ipc.invoke(CHANNELS.uiLayoutSave, state) as Promise<void>,
  };
}

/** U05: the Assets panel's lists (editor only; main checks the role too). */
export function createAssetsApi(ipc: IpcRenderer): AssetsApi {
  return {
    listLuts: () => ipc.invoke(CHANNELS.assetsListLuts) as Promise<LutFileInfo[]>,
    listTree: () => ipc.invoke(CHANNELS.projectListTree) as Promise<ProjectTreeListing>,
  };
}

/** SC01: the authored scene files (editor only; main checks the role and validates the scene). */
export function createSceneApi(ipc: IpcRenderer): SceneApi {
  return {
    load: (name) => ipc.invoke(CHANNELS.sceneLoad, name) as Promise<SceneLoadResult>,
    save: (name, scene) => ipc.invoke(CHANNELS.sceneSave, name, scene) as Promise<void>,
  };
}
