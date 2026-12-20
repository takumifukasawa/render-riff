/**
 * This window's end of the editor <-> output channel (T411): the preload hands it over as a window
 * `message` tagged ENGINE_PORT_TAG (contextBridge cannot carry ports), now and after every new
 * link (either window reloaded). `cb` gets each port wrapped as an EndpointPort, plus the raw
 * scene-view frame port of the same link (SC08, `ports[1]`; null when absent).
 */
import { ENGINE_LINK_DOWN_TAG, ENGINE_PORT_TAG } from '../../../shared/app-windows';
import { messagePortEndpoint, type EndpointPort } from './transport';

export function onEnginePort(
  cb: (port: EndpointPort, frames: MessagePort | null, gameFrames: MessagePort | null) => void,
  onLinkDown: () => void = () => {},
): () => void {
  const onMessage = (e: MessageEvent) => {
    const data = e.data as { type?: unknown } | null;
    if (e.source !== window) return;
    if (data?.type === ENGINE_LINK_DOWN_TAG) {
      onLinkDown();
      return;
    }
    if (data?.type !== ENGINE_PORT_TAG) return;
    const port = e.ports[0];
    if (!port) return;
    // P404: `ports[2]` = the Game view tab's frame port
    cb(messagePortEndpoint(port), e.ports[1] ?? null, e.ports[2] ?? null);
  };
  window.addEventListener('message', onMessage);
  if (window.api?.engine) window.api.engine.requestPort();
  else console.error('[engine] window.api.engine missing: no link to the other window');
  return () => window.removeEventListener('message', onMessage);
}
