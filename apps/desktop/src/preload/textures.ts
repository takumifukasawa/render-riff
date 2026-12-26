import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { FileImportResult } from '../shared/file-import';
import type { TextureFilesApi, TextureRead, TextureSnapshot } from '../shared/texture-files';

/** M4T: the images of the project's `textures/`. */
export function createTexturesApi(ipc: IpcRenderer): TextureFilesApi {
  return {
    files: () => ipc.invoke(CHANNELS.texturesGet) as Promise<TextureSnapshot>,
    onSnapshot: (cb) => {
      const listener = (_e: IpcRendererEvent, s: TextureSnapshot) => cb(s);
      ipc.on(CHANNELS.texturesSnapshot, listener);
      return () => {
        ipc.removeListener(CHANNELS.texturesSnapshot, listener);
      };
    },
    read: (file) => ipc.invoke(CHANNELS.texturesRead, file) as Promise<TextureRead>,
    importFiles: (paths) =>
      ipc.invoke(CHANNELS.texturesImport, [...paths]) as Promise<FileImportResult>,
  };
}
