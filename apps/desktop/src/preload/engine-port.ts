import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { EnginePortApi } from '../shared/preload-api';

/**
 * `window.api.engine` (T411). Main posts this window's ends of one link on every link (start, and
 * after either window reloaded): `ports[0]` = the editor <-> output message channel, `ports[1]` =
 * the scene-view frame channel (SC08). The latest link is held until the page asks
 * (`requestPort`); after that every new link is forwarded at once. An older held link is closed.
 */
export function createEnginePortApi(
  ipc: Pick<IpcRenderer, 'on'>,
  postToMainWorld: (ports: MessagePort[]) => void,
  postLinkDown: () => void = () => {},
): EnginePortApi {
  let held: MessagePort[] | null = null;
  let wanted = false;
  const close = (ports: MessagePort[] | null) => ports?.forEach((p) => p.close());
  ipc.on(CHANNELS.enginePort, (e: IpcRendererEvent) => {
    const ports = [...e.ports];
    if (!ports[0]) return;
    if (wanted) postToMainWorld(ports);
    else {
      close(held);
      held = ports;
    }
  });
  ipc.on(CHANNELS.engineLinkDown, () => {
    // a held (not yet requested) link belongs to the link that just went down
    close(held);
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
