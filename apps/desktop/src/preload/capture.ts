import type { IpcRenderer, IpcRendererEvent } from 'electron';
import type {
  CaptureCandidate,
  CaptureStatus,
  CaptureStreamSettings,
  CaptureTarget,
  PlaybackStatus,
  RecordingInfo,
  RecordingStatus,
} from '../shared/capture';
import { CHANNELS } from '../shared/channels';
import type { CaptureApi } from '../shared/preload-api';

/**
 * `window.api.capture`. Frame ports arrive from main on every page load / utility restart; the
 * latest one is held until the page asks for it (`requestFramePort`), then forwarded as they come.
 */
export function createCaptureApi(
  ipc: IpcRenderer,
  postToMainWorld: (port: MessagePort) => void,
): CaptureApi {
  let held: MessagePort | null = null;
  let wanted = false;
  /** A port was already handed to the page: asking again needs a fresh one from main. */
  let handedOver = false;
  ipc.on(CHANNELS.capturePort, (e: IpcRendererEvent) => {
    const port = e.ports[0];
    if (!port) return;
    if (wanted) {
      handedOver = true;
      postToMainWorld(port);
    } else {
      held?.close();
      held = port;
    }
  });
  return {
    list: (opts) =>
      ipc.invoke(CHANNELS.captureList, { includeWifi: opts?.includeWifi === true }) as Promise<
        CaptureCandidate[]
      >,
    connect: async (target: CaptureTarget) => {
      await ipc.invoke(CHANNELS.captureConnect, target);
    },
    configure: async (settings: CaptureStreamSettings) => {
      await ipc.invoke(CHANNELS.captureConfigure, settings);
    },
    disconnect: async () => {
      await ipc.invoke(CHANNELS.captureDisconnect);
    },
    startRecording: (opts) =>
      ipc.invoke(CHANNELS.captureRecordStart, {
        maxSeconds: opts?.maxSeconds,
      }) as Promise<RecordingStatus>,
    stopRecording: () => ipc.invoke(CHANNELS.captureRecordStop) as Promise<RecordingStatus>,
    listRecordings: () => ipc.invoke(CHANNELS.captureRecordings) as Promise<RecordingInfo[]>,
    play: ({ file, loop }) =>
      ipc.invoke(CHANNELS.capturePlay, { file, loop }) as Promise<PlaybackStatus>,
    stopPlayback: () => ipc.invoke(CHANNELS.capturePlayStop) as Promise<PlaybackStatus>,
    pausePlayback: (paused) =>
      ipc.invoke(CHANNELS.capturePlayPause, paused) as Promise<PlaybackStatus>,
    loopPlayback: (loop) => ipc.invoke(CHANNELS.capturePlayLoop, loop) as Promise<PlaybackStatus>,
    seekPlayback: (index) => ipc.invoke(CHANNELS.capturePlaySeek, index) as Promise<PlaybackStatus>,
    onStatus: (cb) => {
      const listener = (_e: IpcRendererEvent, s: CaptureStatus) => cb(s);
      ipc.on(CHANNELS.captureStatus, listener);
      return () => {
        ipc.removeListener(CHANNELS.captureStatus, listener);
      };
    },
    requestFramePort: () => {
      wanted = true;
      if (held) {
        handedOver = true;
        postToMainWorld(held);
        held = null;
      } else if (handedOver) {
        // The page released its port (last listener left) and wants one again. Main only sends
        // ports on page load / utility restart, so ask for a new one; it arrives via
        // CHANNELS.capturePort like any other.
        ipc.send(CHANNELS.captureRequestPort);
      }
    },
  };
}
