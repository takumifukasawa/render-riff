import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { FunctionFiles } from '../shared/function-files';
import type { FolderFile, FolderNews, SketchApi, SketchReplaceResult } from '../shared/preload-api';

export function createSketchApi(ipc: IpcRenderer): SketchApi {
  /** Subscriptions per folder: main has one watch per folder and window. */
  const folders = new Map<string, number>();
  return {
    load: (name, file, fallback) =>
      ipc.invoke(CHANNELS.sketchLoad, name, file, fallback) as Promise<string>,
    list: (name) => ipc.invoke(CHANNELS.sketchList, name) as Promise<string[]>,
    functionFiles: () => ipc.invoke(CHANNELS.sketchFunctionFiles) as Promise<FunctionFiles>,
    save: (name, text, file) => ipc.invoke(CHANNELS.sketchSave, name, text, file) as Promise<void>,
    replace: (name, file, text, expected) =>
      ipc.invoke(
        CHANNELS.sketchReplace,
        name,
        file,
        text,
        expected,
      ) as Promise<SketchReplaceResult>,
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
    watchFolder: (folder, on) => {
      // the answer and the changes may arrive in either order: changes wait for the answer, and
      // those it includes already (`seq`) are dropped
      let from: number | null = null;
      let early: (FolderNews & { seq: number })[] = [];
      let open = true;
      const tell = (m: FolderNews) =>
        'change' in m ? on.onChange(m.change) : on.onMisnamed?.(m.misnamed);
      const listener = (_e: IpcRendererEvent, m: FolderNews & { seq: number }) => {
        if (('change' in m ? m.change : m).folder !== folder) return;
        if (from === null) early.push(m);
        else if (m.seq > from) tell(m);
      };
      const close = () => {
        if (!open) return;
        open = false;
        ipc.removeListener(CHANNELS.sketchFolderChange, listener);
        const left = (folders.get(folder) ?? 1) - 1;
        folders.set(folder, left);
        if (left === 0) void ipc.invoke(CHANNELS.sketchUnwatchFolder, folder).catch(() => {});
      };
      ipc.on(CHANNELS.sketchFolderChange, listener);
      folders.set(folder, (folders.get(folder) ?? 0) + 1);
      (
        ipc.invoke(CHANNELS.sketchWatchFolder, folder) as Promise<{
          seq: number;
          files: FolderFile[];
          misnamed: string[];
        }>
      ).then(
        (r) => {
          if (!open) return;
          from = r.seq;
          const held = early;
          early = [];
          on.onFiles(r.files);
          if (open && r.misnamed.length > 0) on.onMisnamed?.(r.misnamed);
          for (const m of held) if (open && m.seq > r.seq) tell(m);
        },
        (e: unknown) => {
          if (!open) return;
          close();
          on.onError?.(e instanceof Error ? e.message : String(e));
        },
      );
      return close;
    },
  };
}
