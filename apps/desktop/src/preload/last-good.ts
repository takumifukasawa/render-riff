import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { LastGood } from '../shared/last-good';
import type { LastGoodApi } from '../shared/preload-api';

export function createLastGoodApi(ipc: IpcRenderer): LastGoodApi {
  return {
    load: () => ipc.invoke(CHANNELS.lastGoodLoad) as Promise<LastGood | null>,
    save: (data) => ipc.invoke(CHANNELS.lastGoodSave, data) as Promise<void>,
  };
}
