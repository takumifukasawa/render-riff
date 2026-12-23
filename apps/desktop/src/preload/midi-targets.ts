import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { ProjectMidiTargets } from '../shared/project-midi';
import type { MidiTargetsApi } from '../shared/preload-api';

/** VM1: the project's MIDI slot -> param assignments (main checks who may change them). */
export function createMidiTargetsApi(ipc: IpcRenderer): MidiTargetsApi {
  return {
    get: () => ipc.invoke(CHANNELS.midiTargetsGet) as Promise<ProjectMidiTargets>,
    set: (slot, change) =>
      ipc.invoke(CHANNELS.midiTargetsSet, slot, change) as Promise<{ problem: string | null }>,
    onChanged: (cb) => {
      const listener = (_e: IpcRendererEvent, t: ProjectMidiTargets) => cb(t);
      ipc.on(CHANNELS.midiTargetsChanged, listener);
      return () => {
        ipc.removeListener(CHANNELS.midiTargetsChanged, listener);
      };
    },
  };
}
