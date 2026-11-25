import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { SketchApi } from '../shared/preload-api';

export function createSketchApi(ipc: IpcRenderer): SketchApi {
  return {
    load: (name) => ipc.invoke(CHANNELS.sketchLoad, name) as Promise<string>,
    save: (name, text) => ipc.invoke(CHANNELS.sketchSave, name, text) as Promise<void>,
    onExternalChange: (cb) => {
      const listener = (_e: IpcRendererEvent, change: { name: string; text: string }) => cb(change);
      ipc.on(CHANNELS.sketchExternalChange, listener);
      return () => {
        ipc.removeListener(CHANNELS.sketchExternalChange, listener);
      };
    },
  };
}
