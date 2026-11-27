/**
 * Editor-window boot (T411, decision 0011 #2): the page's EngineClient, linked to the output
 * window's engine service over a `MessagePort` that main hands to both pages. Until the first
 * port arrives, messages queue in the client; a new port (the output page reloaded) replaces the
 * old one. Nothing here touches the GPU: the editor has no device (import-graph check,
 * host/window-split.test.ts).
 */
import { setEngineClient } from './engine-client';
import { onEnginePort } from './engine-port';
import { createEngineClient, type EngineClient } from './transport';

let client: EngineClient | null = null;

export function bootEditor(): void {
  if (client) return;
  const c = createEngineClient();
  client = c;
  setEngineClient(c);
  onEnginePort(
    (port) => {
      c.setPort(port);
      console.info('[editor] linked to the output window');
    },
    // output window closed / crashed / reloading: pending requests reject, commands are refused,
    // and the status line says so until the next port arrives
    () => c.setLinkDown('output window closed or reloading'),
  );
}
