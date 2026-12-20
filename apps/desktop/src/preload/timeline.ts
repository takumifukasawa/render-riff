import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type {
  TimelineCreateOptions,
  TimelineSnapshot,
  TimelineWriteResult,
} from '../shared/timeline-files';
import type { TimelineFilesApi } from '../shared/preload-api';

/** TL07: both windows read; TB2: the editor saves / creates (main checks the role). */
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
    save: (name, text) =>
      ipc.invoke(CHANNELS.timelineSave, { name, text }) as Promise<TimelineWriteResult>,
    create: (name, opts?: TimelineCreateOptions) =>
      ipc.invoke(CHANNELS.timelineCreate, {
        name,
        duration: opts?.duration,
        displayRate: opts?.displayRate,
      }) as Promise<TimelineWriteResult>,
  };
}
