/**
 * This window's end of the editor <-> output channel (T411): the preload hands it over as a window
 * `message` tagged ENGINE_PORT_TAG (contextBridge cannot carry ports), now and after every new
 * link (either window reloaded). `cb` gets each port wrapped as an EndpointPort.
 */
import { ENGINE_LINK_DOWN_TAG, ENGINE_PORT_TAG } from '../../../shared/app-windows';
import { messagePortEndpoint, type EndpointPort } from './transport';

const SPIKE_RAW_PORT = import.meta.env['VITE_RENDER_RIFF_TEST_HOOKS'] === '1';

export function onEnginePort(
  cb: (port: EndpointPort) => void,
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
    // spike SC07 (test builds only): the raw port, so a probe can post transferables on it
    if (SPIKE_RAW_PORT)
      (window as { __renderRiffRawEnginePort?: MessagePort }).__renderRiffRawEnginePort = port;
    cb(messagePortEndpoint(port));
  };
  window.addEventListener('message', onMessage);
  if (window.api?.engine) window.api.engine.requestPort();
  else console.error('[engine] window.api.engine missing: no link to the other window');
  return () => window.removeEventListener('message', onMessage);
}
