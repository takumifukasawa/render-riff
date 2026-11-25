// Preload entry (built as CommonJS, sandboxed). Later tasks extend `api`.
import { contextBridge } from 'electron';
import type { PreloadApi } from '../shared/preload-api';

const api: PreloadApi = {
  versions: {
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
  },
};

contextBridge.exposeInMainWorld('api', api);
