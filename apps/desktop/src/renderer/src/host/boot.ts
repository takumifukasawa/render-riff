/**
 * One-window boot (T403, decision 0011 #3): the engine side (render host, Engine, engine
 * service) and the UI side (EngineClient) in one page, linked by the in-process transport.
 * T411 splits this: the engine side boots in the output page, the UI side in the editor page,
 * and the transport becomes a MessagePort.
 */
import { getEngine } from '../engine';
import { getAppHost } from './app-host';
import { setEngineClient } from './engine-client';
import { startEngineService, type EngineService } from './engine-service';
import { getOutputSurfaces } from './surfaces';
import { createInProcessTransport } from './transport';

let service: EngineService | null = null;

export function bootEngine(): void {
  if (service) return;
  const { client, endpoint } = createInProcessTransport();
  service = startEngineService({
    endpoint,
    host: getAppHost(),
    engine: getEngine(),
    surfaces: getOutputSurfaces(),
    compiler: window.api?.compiler,
    sketch: window.api?.sketch,
    lastGood: window.api?.lastGood,
    // the scene monitor's input travels as protocol messages, like the UI's
    sendCommand: (cmd) => client.send(cmd),
  });
  setEngineClient(client);
}

/** Engine-side handle for the in-process dev / test hooks (not for UI code). */
export function getEngineService(): EngineService | null {
  return service;
}
