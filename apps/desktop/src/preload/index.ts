// Preload entry (built as CommonJS, sandboxed). Later tasks extend `api`.
import { contextBridge, ipcRenderer } from 'electron';
import type { PreloadApi } from '../shared/preload-api';
import { createSketchApi } from './sketch';

const api: PreloadApi = {
  versions: {
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
  },
  sketch: createSketchApi(ipcRenderer),
};

contextBridge.exposeInMainWorld('api', api);
