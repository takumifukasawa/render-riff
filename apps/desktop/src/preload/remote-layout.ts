import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { RemoteLayoutState } from '../shared/remote/layout';
import type { RemoteLayoutApi } from '../shared/preload-api';

/** F5-3b: the iPhone remote layout main serves (output window only; main checks the role). */
export function createRemoteLayoutApi(ipc: IpcRenderer): RemoteLayoutApi {
  return {
    get: () => ipc.invoke(CHANNELS.remoteLayoutGet) as Promise<RemoteLayoutState>,
    onChange: (cb) => {
      const listener = (_e: IpcRendererEvent, s: RemoteLayoutState) => cb(s);
      ipc.on(CHANNELS.remoteLayoutChanged, listener);
      return () => {
        ipc.removeListener(CHANNELS.remoteLayoutChanged, listener);
      };
    },
  };
}
