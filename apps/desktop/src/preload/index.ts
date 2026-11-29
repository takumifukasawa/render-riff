// Preload entry (built as CommonJS, sandboxed). Later tasks extend `api`.
import { contextBridge, ipcRenderer } from 'electron';
import { CAPTURE_PORT_TAG } from '../shared/capture';
import { CHANNELS } from '../shared/channels';
import { isPanelId } from '../shared/panels';
import type { CompileRequest, CompileResponse } from '../shared/compiler-protocol';
import type { PreloadApi } from '../shared/preload-api';
import { ENGINE_LINK_DOWN_TAG, ENGINE_PORT_TAG, roleFromSearch } from '../shared/app-windows';
import { apiForRole } from './role-api';
import { createCaptureApi } from './capture';
import { createEnginePortApi } from './engine-port';
import { createLastGoodApi } from './last-good';
import { createSessionValuesApi } from './session-values';
import { createSketchApi } from './sketch';
import { createAssetsApi, createSceneApi, createUiLayoutApi } from './ui-layout';
import type { PlacementState } from '../shared/output-placement';

function createMenuApi(): PreloadApi['menu'] {
  return {
    onStage3Toggle: (cb) => {
      const listener = () => cb();
      ipcRenderer.on(CHANNELS.menuStage3Toggle, listener);
      return () => {
        ipcRenderer.removeListener(CHANNELS.menuStage3Toggle, listener);
      };
    },
    onShowPanel: (cb) => {
      const listener = (_e: unknown, id: unknown) => {
        if (isPanelId(id)) cb(id);
      };
      ipcRenderer.on(CHANNELS.menuShowPanel, listener);
      return () => {
        ipcRenderer.removeListener(CHANNELS.menuShowPanel, listener);
      };
    },
    onSceneMonitorToggle: (cb) => {
      const listener = () => cb();
      ipcRenderer.on(CHANNELS.menuSceneMonitor, listener);
      return () => {
        ipcRenderer.removeListener(CHANNELS.menuSceneMonitor, listener);
      };
    },
  };
}

function createPlacementApi(): PreloadApi['placement'] {
  return {
    get: () => ipcRenderer.invoke(CHANNELS.placementGet) as Promise<PlacementState>,
    set: (settings) =>
      ipcRenderer.invoke(CHANNELS.placementSet, settings) as Promise<PlacementState>,
    toggleFullscreen: () =>
      ipcRenderer.invoke(CHANNELS.placementToggleFullscreen) as Promise<PlacementState>,
    onChange: (cb) => {
      const listener = (_e: unknown, s: PlacementState) => cb(s);
      ipcRenderer.on(CHANNELS.placementChanged, listener);
      return () => {
        ipcRenderer.removeListener(CHANNELS.placementChanged, listener);
      };
    },
  };
}

const full: PreloadApi = {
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
    async restart(): Promise<void> {
      await ipcRenderer.invoke(CHANNELS.compileRestart);
    },
  },
  sketch: createSketchApi(ipcRenderer),
  menu: createMenuApi(),
  lastGood: createLastGoodApi(ipcRenderer),
  sessionValues: createSessionValuesApi(ipcRenderer),
  placement: createPlacementApi(),
  uiLayout: createUiLayoutApi(ipcRenderer),
  assets: createAssetsApi(ipcRenderer),
  scene: createSceneApi(ipcRenderer),
  engine: createEnginePortApi(
    ipcRenderer,
    (ports) => {
      window.postMessage({ type: ENGINE_PORT_TAG }, '*', ports);
    },
    () => {
      window.postMessage({ type: ENGINE_LINK_DOWN_TAG }, '*');
    },
  ),
  capture: createCaptureApi(ipcRenderer, (port) => {
    // Hand the port to the main world (contextBridge cannot carry MessagePorts).
    window.postMessage({ type: CAPTURE_PORT_TAG }, '*', [port]);
  }),
};

contextBridge.exposeInMainWorld('api', apiForRole(roleFromSearch(location.search), full));
