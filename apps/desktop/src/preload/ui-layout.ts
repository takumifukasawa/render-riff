import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { UiLayoutApi } from '../shared/preload-api';
import type { UiLayoutState } from '../shared/ui-layout';

export function createUiLayoutApi(ipc: IpcRenderer): UiLayoutApi {
  return {
    load: () => ipc.invoke(CHANNELS.uiLayoutLoad) as Promise<UiLayoutState>,
    save: (state) => ipc.invoke(CHANNELS.uiLayoutSave, state) as Promise<void>,
  };
}
