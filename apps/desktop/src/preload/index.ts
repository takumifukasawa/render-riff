// Preload entry (built as CommonJS, sandboxed). Later tasks extend `api`.
import { contextBridge, ipcRenderer } from 'electron';
import { CAPTURE_PORT_TAG } from '../shared/capture';
import { CHANNELS } from '../shared/channels';
import type { ExportRunAnswer } from '../shared/export/report';
import type { BrowseResult, ChooseStart } from '../shared/folder-browse';
import { isPanelId } from '../shared/panels';
import { isProjectMenuRequest } from '../shared/project-switch';
import { createProjectApi } from './project';
import { createChromeApi } from './chrome';
import type { CompileRequest, CompileResponse } from '../shared/compiler-protocol';
import type { PreloadApi } from '../shared/preload-api';
import { ENGINE_LINK_DOWN_TAG, ENGINE_PORT_TAG, roleFromSearch } from '../shared/app-windows';
import { apiForRole } from './role-api';
import { createCaptureApi } from './capture';
import { createControlApi } from './control';
import { createEditorAsks, createUnsavedApi } from './editor-ask';
import { createEnginePortApi } from './engine-port';
import { createLastGoodApi } from './last-good';
import { createSessionValuesApi } from './session-values';
import { createScriptsApi, createScriptToolsApi, createScriptTrustApi } from './scripts';
import { createSketchApi } from './sketch';
import { createAudioFilesApi } from './audio';
import { createOutputAudioApi } from './output-audio';
import { createTexturesApi } from './textures';
import { createRemoteLayoutApi } from './remote-layout';
import { createMidiTargetsApi } from './midi-targets';
import { createTimelineFilesApi } from './timeline';
import { createAssetsApi, createSceneApi, createUiLayoutApi } from './ui-layout';
import type { PlacementState } from '../shared/output-placement';
import type { PlaySettings } from '../shared/play-settings';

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
    onProject: (cb) => {
      const listener = (_e: unknown, req: unknown) => {
        if (isProjectMenuRequest(req)) cb(req);
      };
      ipcRenderer.on(CHANNELS.menuProject, listener);
      return () => {
        ipcRenderer.removeListener(CHANNELS.menuProject, listener);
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
    show: () => ipcRenderer.invoke(CHANNELS.outputShow) as Promise<PlacementState>,
    hide: () => ipcRenderer.invoke(CHANNELS.outputHide) as Promise<PlacementState>,
    onChange: (cb) => {
      const listener = (_e: unknown, s: PlacementState) => cb(s);
      ipcRenderer.on(CHANNELS.placementChanged, listener);
      return () => {
        ipcRenderer.removeListener(CHANNELS.placementChanged, listener);
      };
    },
  };
}

/** MD1: main's questions to the editor page (nothing asks the output). */
const editorAsks = createEditorAsks(ipcRenderer);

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
  textures: createTexturesApi(ipcRenderer),
  timelineFiles: createTimelineFilesApi(ipcRenderer),
  menu: createMenuApi(),
  lastGood: createLastGoodApi(ipcRenderer),
  sessionValues: createSessionValuesApi(ipcRenderer),
  placement: createPlacementApi(),
  uiLayout: createUiLayoutApi(ipcRenderer, editorAsks),
  assets: createAssetsApi(ipcRenderer),
  audioFiles: createAudioFilesApi(ipcRenderer),
  scene: createSceneApi(ipcRenderer, editorAsks),
  project: createProjectApi(ipcRenderer),
  chrome: createChromeApi(ipcRenderer),
  playSettings: {
    get: () => ipcRenderer.invoke(CHANNELS.playSettingsGet) as Promise<PlaySettings>,
    // re-pick the known keys so nothing else rides along (main merges what is given)
    set: (s) =>
      ipcRenderer.invoke(CHANNELS.playSettingsSet, {
        ...(s.startStandalone !== undefined ? { startStandalone: s.startStandalone } : {}),
        ...(s.avOffsetMs !== undefined ? { avOffsetMs: s.avOffsetMs } : {}),
      }) as Promise<PlaySettings>,
  },
  outputAudio: createOutputAudioApi(ipcRenderer, location.search),
  remoteLayout: createRemoteLayoutApi(ipcRenderer),
  midiTargets: createMidiTargetsApi(ipcRenderer),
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
  // AI01: the external API's calls routed to this window (both roles)
  control: createControlApi(ipcRenderer),
  // SB02: the project scripts loader (output window only)
  scripts: createScriptsApi(ipcRenderer),
  // SB05: the scripts' trust prompt (editor window only)
  scriptTrust: createScriptTrustApi(ipcRenderer),
  // SB06: scripts.status / Open in editor (editor window only)
  scriptTools: createScriptToolsApi(ipcRenderer),
  // F6-8: the web player export (editor window only)
  exportWeb: {
    choose: () => ipcRenderer.invoke(CHANNELS.exportChoose) as Promise<ChooseStart>,
    confirmChoice: (path) =>
      ipcRenderer.invoke(CHANNELS.exportChooseConfirm, path) as Promise<
        BrowseResult<{ path: string }>
      >,
    run: (info, opts) =>
      ipcRenderer.invoke(CHANNELS.exportRun, info, opts) as Promise<ExportRunAnswer>,
    onShadersNow: (get) => editorAsks.handle('export.shadersNow', get),
  },
  // MS1: the question before a quit / reload / close (editor window only)
  unsaved: createUnsavedApi(editorAsks),
};

contextBridge.exposeInMainWorld('api', apiForRole(roleFromSearch(location.search), full));
