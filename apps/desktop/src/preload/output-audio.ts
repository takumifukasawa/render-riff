import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { AudioSnapshot } from '../shared/audio-files';
import type { PlaySettings } from '../shared/play-settings';
import type { OutputAudioApi } from '../shared/preload-api';

/**
 * CA4 (decision 0037 §3): what the output's audio clock needs from main. `background` comes from
 * the page URL (`bg=1`, set by main in background mode: CLAUDECODE / RENDER_RIFF_BACKGROUND=1,
 * e2e); a page claiming it only goes silent. Main checks the role on every channel.
 */
export function createOutputAudioApi(ipc: IpcRenderer, search: string): OutputAudioApi {
  return {
    background: new URLSearchParams(search).get('bg') === '1',
    files: () => ipc.invoke(CHANNELS.audioGet) as Promise<AudioSnapshot>,
    onFiles: (cb) => {
      const listener = (_e: IpcRendererEvent, s: AudioSnapshot) => cb(s);
      ipc.on(CHANNELS.audioSnapshot, listener);
      return () => {
        ipc.removeListener(CHANNELS.audioSnapshot, listener);
      };
    },
    avOffsetMs: () =>
      (ipc.invoke(CHANNELS.playSettingsGet) as Promise<PlaySettings>).then((s) => s.avOffsetMs),
    onAvOffsetMs: (cb) => {
      const listener = (_e: IpcRendererEvent, s: PlaySettings) => cb(s.avOffsetMs);
      ipc.on(CHANNELS.playSettingsChanged, listener);
      return () => {
        ipc.removeListener(CHANNELS.playSettingsChanged, listener);
      };
    },
  };
}
