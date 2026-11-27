import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { EnginePortApi } from '../shared/preload-api';

/**
 * `window.api.engine` (T411). Main posts one end of the editor <-> output channel on every link
 * (start, and after either window reloaded). The latest port is held until the page asks
 * (`requestPort`); after that every new port is forwarded at once. An older held port is closed.
 */
export function createEnginePortApi(
  ipc: Pick<IpcRenderer, 'on'>,
  postToMainWorld: (port: MessagePort) => void,
): EnginePortApi {
  let held: MessagePort | null = null;
  let wanted = false;
  ipc.on(CHANNELS.enginePort, (e: IpcRendererEvent) => {
    const port = e.ports[0];
    if (!port) return;
    if (wanted) postToMainWorld(port);
    else {
      held?.close();
      held = port;
    }
  });
  return {
    requestPort: () => {
      wanted = true;
      if (held) {
        postToMainWorld(held);
        held = null;
      }
    },
  };
}
