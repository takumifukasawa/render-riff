/**
 * Output-window boot (T411, decision 0011 #2): the engine side lives here and only here (render
 * host = the ONE GPUDevice + rAF loop, Engine, engine service, MIDI input, compiler client,
 * last-good). It is served to:
 *
 * - the EDITOR window over a `MessagePort` (main links the two pages; a new port replaces the
 *   previous editor port, so an editor reload / crash never stops this page);
 * - this page's own small UI (stage-3 canvas shell, capture debug view) over in-process ports.
 */
import { getEngine } from '../engine';
import { getMidi } from '../midi';
import { AUTOSHOW as CAPTURE_DEBUG_AUTOSHOW } from '../capture/view/shortcut';
import { getAppHost } from './app-host';
import { setEngineClient } from './engine-client';
import { onEnginePort } from './engine-port';
import { startEngineService, type EngineService } from './engine-service';
import { getOutputSurfaces } from './surfaces';
import { createEngineClient, createEngineEndpoint, createInProcessPorts } from './transport';

let service: EngineService | null = null;

export function bootOutput(): void {
  if (service) return;
  const endpoint = createEngineEndpoint();
  // this page's UI
  const [ui, engineSide] = createInProcessPorts();
  const local = createEngineClient(ui);
  service = startEngineService({
    endpoint,
    host: getAppHost(),
    engine: getEngine(),
    surfaces: getOutputSurfaces(),
    compiler: window.api?.compiler,
    sketch: window.api?.sketch,
    lastGood: window.api?.lastGood,
    midi: getMidi(),
    captureDebugOpen: CAPTURE_DEBUG_AUTOSHOW,
    // the scene monitor's input travels as protocol messages, like the editor's
    sendCommand: (cmd) => local.send(cmd),
  });
  endpoint.connect(engineSide);
  setEngineClient(local);
  // the editor window (one at a time: a new link replaces the old one)
  let detachEditor: (() => void) | null = null;
  let editorPort: { close(): void } | null = null;
  onEnginePort((port, frames) => {
    detachEditor?.();
    editorPort?.close();
    editorPort = port;
    // SC08: the scene-view frame port of this link (the previous one is closed); the tab is shown
    // again only when the new editor says so, which can only arrive on the port connected below
    service?.linkSceneTab(frames);
    detachEditor = endpoint.connect(port);
    console.info('[engine] editor linked');
  });
}

/** Engine-side handle for the output page's dev / test hooks (not for UI code). */
export function getEngineService(): EngineService | null {
  return service;
}
