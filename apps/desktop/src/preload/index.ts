// Preload entry (built as CommonJS, sandboxed). Later tasks extend `api`.
import { contextBridge, ipcRenderer } from 'electron';
import { CAPTURE_PORT_TAG } from '../shared/capture';
import { CHANNELS } from '../shared/channels';
import type { CompileRequest, CompileResponse } from '../shared/compiler-protocol';
import type { PreloadApi } from '../shared/preload-api';
import { createCaptureApi } from './capture';
import { createSketchApi } from './sketch';

const api: PreloadApi = {
  versions: {
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
  },
  compiler: {
    async compile(req: CompileRequest): Promise<CompileResponse> {
      // Re-pick the fields so nothing else can ride along.
      const { sketchPath, fragmentId, code, revision } = req;
      const t0 = performance.now();
      const res = (await ipcRenderer.invoke(CHANNELS.compile, {
        sketchPath,
        fragmentId,
        code,
        revision,
      })) as CompileResponse;
      res.timing.ipcRoundTripMs = performance.now() - t0;
      return res;
    },
  },
  sketch: createSketchApi(ipcRenderer),
  capture: createCaptureApi(ipcRenderer, (port) => {
    // Hand the port to the main world (contextBridge cannot carry MessagePorts).
    window.postMessage({ type: CAPTURE_PORT_TAG }, '*', [port]);
  }),
};

contextBridge.exposeInMainWorld('api', api);
