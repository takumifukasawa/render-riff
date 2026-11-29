import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { LastGoodParam } from '../shared/last-good';
import type { SessionValuesApi } from '../shared/preload-api';

export function createSessionValuesApi(ipc: IpcRenderer): SessionValuesApi {
  return {
    load: () => ipc.invoke(CHANNELS.sessionValuesLoad) as Promise<Record<string, LastGoodParam>>,
    save: (values) => ipc.invoke(CHANNELS.sessionValuesSave, values) as Promise<void>,
  };
}
