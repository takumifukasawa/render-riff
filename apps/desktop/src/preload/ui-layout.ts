import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { AssetsApi, SceneApi, SceneLoadResult, UiLayoutApi } from '../shared/preload-api';
import type { ProjectTreeListing } from '../shared/project-tree';
import type { SceneSaveAnswer } from '../shared/scene-save';
import type { UiLayoutState } from '../shared/ui-layout';
import type { EditorAsks } from './editor-ask';

export function createUiLayoutApi(ipc: IpcRenderer, asks: EditorAsks): UiLayoutApi {
  return {
    load: () => ipc.invoke(CHANNELS.uiLayoutLoad) as Promise<UiLayoutState>,
    save: (state) => ipc.invoke(CHANNELS.uiLayoutSave, state) as Promise<void>,
    onFlush: (flush) => asks.handle('layout.flush', flush),
  };
}

/** U05: the Assets panel's lists (editor only; main checks the role too). */
export function createAssetsApi(ipc: IpcRenderer): AssetsApi {
  return {
    listTree: () => ipc.invoke(CHANNELS.projectListTree) as Promise<ProjectTreeListing>,
  };
}

/** SC01: the authored scene files (editor only; main checks the role and validates the scene). */
export function createSceneApi(ipc: IpcRenderer, asks: EditorAsks): SceneApi {
  return {
    load: (name) => ipc.invoke(CHANNELS.sceneLoad, name) as Promise<SceneLoadResult>,
    save: (name, scene, mode) =>
      ipc.invoke(CHANNELS.sceneSave, name, scene, mode) as Promise<SceneSaveAnswer>,
    onFlush: (flush) => asks.handle('scene.flush', flush),
    list: () => ipc.invoke(CHANNELS.sceneList) as Promise<string[]>,
    openName: () =>
      ipc.invoke(CHANNELS.sceneOpenName) as Promise<{ name: string; problem?: string }>,
    remember: (name) => ipc.invoke(CHANNELS.sceneRemember, name) as Promise<void>,
    create: (name) => ipc.invoke(CHANNELS.sceneCreate, name) as Promise<void>,
  };
}
