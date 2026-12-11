import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { TimelineSnapshot } from '../shared/timeline-files';
import type { TimelineFilesApi } from '../shared/preload-api';

/** TL07: both windows (read-only). */
export function createTimelineFilesApi(ipc: IpcRenderer): TimelineFilesApi {
  return {
    get: () => ipc.invoke(CHANNELS.timelineGet) as Promise<TimelineSnapshot>,
    onSnapshot: (cb) => {
      const listener = (_e: IpcRendererEvent, snapshot: TimelineSnapshot) => cb(snapshot);
      ipc.on(CHANNELS.timelineSnapshot, listener);
      return () => {
        ipc.removeListener(CHANNELS.timelineSnapshot, listener);
      };
    },
  };
}
