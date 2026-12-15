import { webUtils, type IpcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { AudioImportResult, AudioSnapshot } from '../shared/audio-files';
import type { AudioFilesApi } from '../shared/preload-api';

/** CA2: the project's audio list (editor only; main checks the role on every channel). */
export function createAudioFilesApi(ipc: IpcRenderer): AudioFilesApi {
  return {
    get: () => ipc.invoke(CHANNELS.audioGet) as Promise<AudioSnapshot>,
    onSnapshot: (cb) => {
      const listener = (_e: IpcRendererEvent, snapshot: AudioSnapshot) => cb(snapshot);
      ipc.on(CHANNELS.audioSnapshot, listener);
      return () => {
        ipc.removeListener(CHANNELS.audioSnapshot, listener);
      };
    },
    pathsOf: (files) => files.map((f) => webUtils.getPathForFile(f)).filter((p) => p !== ''),
    importFiles: (paths) =>
      ipc.invoke(CHANNELS.audioImport, [...paths]) as Promise<AudioImportResult>,
  };
}
