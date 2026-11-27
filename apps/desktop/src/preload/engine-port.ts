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
  postLinkDown: () => void = () => {},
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
  ipc.on(CHANNELS.engineLinkDown, () => {
    // a held (not yet requested) port belongs to the link that just went down
    held?.close();
    held = null;
    postLinkDown();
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
