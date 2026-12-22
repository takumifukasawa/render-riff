import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { FunctionFiles } from '../shared/function-files';
import type { SketchApi } from '../shared/preload-api';

export function createSketchApi(ipc: IpcRenderer): SketchApi {
  return {
    load: (name, file, fallback) =>
      ipc.invoke(CHANNELS.sketchLoad, name, file, fallback) as Promise<string>,
    list: (name) => ipc.invoke(CHANNELS.sketchList, name) as Promise<string[]>,
    functionFiles: () => ipc.invoke(CHANNELS.sketchFunctionFiles) as Promise<FunctionFiles>,
    save: (name, text, file) => ipc.invoke(CHANNELS.sketchSave, name, text, file) as Promise<void>,
    onExternalChange: (cb) => {
      const listener = (
        _e: IpcRendererEvent,
        change: { name: string; file?: string; text: string },
      ) => cb(change);
      ipc.on(CHANNELS.sketchExternalChange, listener);
      return () => {
        ipc.removeListener(CHANNELS.sketchExternalChange, listener);
      };
    },
  };
}
