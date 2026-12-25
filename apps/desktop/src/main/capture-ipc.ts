import { app, ipcMain, MessageChannelMain, utilityProcess, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import {
  emptyCaptureStats,
  type CaptureCandidate,
  type CaptureStatus,
  type PlaybackStatus,
  type RecordingInfo,
  type RecordingStatus,
} from '../shared/capture';
import { CHANNELS } from '../shared/channels';
import {
  assertCaptureTarget,
  assertFrameIndex,
  assertMaxSeconds,
  assertRecordingFile,
  assertStreamSettings,
} from '../shared/ipc-validation';
import {
  captureUtilityArgs,
  createCaptureHost,
  type CaptureHost,
  type CaptureUtilityHandle,
} from './capture-host';
import { installQuitFinalizer, type QuitApp } from './capture-quit';
import { guardedHandle, senderHasRole, trustedOrigins } from './ipc-guard';
import { isTrustedSenderUrl } from '../shared/ipc-validation';

/**
 * The status the windows get when the utility stops or starts (the iPhone module turned off / on):
 * no `recording`, no error. The source store lists the recordings again on it.
 */
const offStatus = (): CaptureStatus => ({
  state: 'idle',
  target: null,
  link: null,
  endpoint: null,
  lastError: null,
  device: null,
  stats: emptyCaptureStats(),
});

export function recordingsDir(): string {
  return join(app.getPath('userData'), 'recordings');
}

function forkCaptureUtility(): CaptureUtilityHandle {
  // The utility has no `app`; it gets the recordings directory as an argument.
  const child = utilityProcess.fork(
    join(import.meta.dirname, 'capture.js'),
    captureUtilityArgs(recordingsDir(), process.env, app.isPackaged),
    { serviceName: 'render-riff-capture' },
  );
  return {
    post: (m) => child.postMessage(m),
    postPort: (port) =>
      child.postMessage({ type: 'frame-port' }, [port as Electron.MessagePortMain]),
    onMessage: (cb) => child.on('message', cb),
    onExit: (cb) => child.on('exit', cb),
    kill: () => {
      child.kill();
    },
  };
}

/**
 * Start the capture utility once and register the capture IPC. Call `attachWindow` for the app
 * window: it receives status pushes, and a fresh frame port on every page load (and after a
 * utility restart). `quits`: whose `before-quit` finalizes a recording (index.ts: the quit gate).
 */
export function setupCapture(quits: QuitApp) {
  let win: BrowserWindow | null = null;
  const live = () => (win && !win.isDestroyed() ? win : null);
  /** T411: the editor shows the capture status too (frames go to the output window only). */
  const statusWins = new Set<BrowserWindow>();
  const sendStatus = (s: CaptureStatus) => {
    live()?.webContents.send(CHANNELS.captureStatus, s);
    for (const w of [...statusWins]) {
      if (w.isDestroyed()) statusWins.delete(w);
      else if (w !== win) w.webContents.send(CHANNELS.captureStatus, s);
    }
  };
  const makeHost = () => {
    const h: CaptureHost = createCaptureHost(forkCaptureUtility, {
      makePortPair: () => {
        const { port1, port2 } = new MessageChannelMain();
        return [port1, port2];
      },
      sendRendererPort: (port) => {
        const w = live();
        if (w)
          w.webContents.postMessage(CHANNELS.capturePort, null, [port as Electron.MessagePortMain]);
        else (port as Electron.MessagePortMain).close();
      },
      // CF1: a host that was turned off still answers its `record-stop` with a status: not the state
      onStatus: (s) => {
        if (h === host) sendStatus(s);
      },
    });
    return h;
  };
  /**
   * Decision 0042 §4: no utility while the iPhone module is off (no discovery, nothing can
   * connect); `setEnabled` starts / stops it. Off until main has read the project's modules.
   */
  let host: CaptureHost | null = null;
  /** F5-7: the `render-riff/remote` plugin flag; a new utility gets it (capture-host re-applies it after a crash). */
  let remoteOn = false;
  const sendRemote = (h: CaptureHost) =>
    void h.request({ type: 'remote-enable', enabled: remoteOn }).catch(() => {});
  const need = (): CaptureHost => {
    if (!host) throw new Error('the iPhone module is disabled (project.json settings.modules)');
    return host;
  };
  guardedHandle(ipcMain, CHANNELS.captureList, async (_e, opts: unknown) => {
    const includeWifi =
      typeof opts === 'object' &&
      opts !== null &&
      (opts as { includeWifi?: unknown }).includeWifi === true;
    return (await need().request({ type: 'list', includeWifi })) as CaptureCandidate[];
  });
  guardedHandle(ipcMain, CHANNELS.captureConnect, async (_e, target: unknown) => {
    await need().request({ type: 'connect', target: assertCaptureTarget(target) });
  });
  guardedHandle(ipcMain, CHANNELS.captureDisconnect, async () => {
    await need().request({ type: 'disconnect' });
  });
  guardedHandle(ipcMain, CHANNELS.captureConfigure, async (_e, settings: unknown) => {
    await need().request({ type: 'configure', settings: assertStreamSettings(settings) });
  });
  guardedHandle(ipcMain, CHANNELS.captureRecordStart, async (_e, opts: unknown) => {
    const o = (typeof opts === 'object' && opts !== null ? opts : {}) as { maxSeconds?: unknown };
    const maxSeconds = assertMaxSeconds(o.maxSeconds);
    return (await need().request({ type: 'record-start', maxSeconds })) as RecordingStatus;
  });
  guardedHandle(ipcMain, CHANNELS.captureRecordStop, async () => {
    return (await need().request({ type: 'record-stop' })) as RecordingStatus;
  });
  guardedHandle(ipcMain, CHANNELS.captureRecordings, async () => {
    // the Assets panel lists them too: none while the iPhone module is off (not an error)
    if (!host) return [] as RecordingInfo[];
    return (await host.request({ type: 'recordings-list' })) as RecordingInfo[];
  });
  guardedHandle(ipcMain, CHANNELS.capturePlay, async (_e, req: unknown) => {
    const o = (typeof req === 'object' && req !== null ? req : {}) as {
      file?: unknown;
      loop?: unknown;
    };
    const file = assertRecordingFile(o.file);
    return (await need().request({ type: 'play', file, loop: o.loop === true })) as PlaybackStatus;
  });
  guardedHandle(ipcMain, CHANNELS.capturePlayStop, async () => {
    return (await need().request({ type: 'play-stop' })) as PlaybackStatus;
  });
  guardedHandle(ipcMain, CHANNELS.capturePlayPause, async (_e, paused: unknown) => {
    return (await need().request({
      type: 'play-pause',
      paused: paused === true,
    })) as PlaybackStatus;
  });
  guardedHandle(ipcMain, CHANNELS.capturePlayLoop, async (_e, loop: unknown) => {
    return (await need().request({ type: 'play-loop', loop: loop === true })) as PlaybackStatus;
  });
  guardedHandle(ipcMain, CHANNELS.capturePlaySeek, async (_e, index: unknown) => {
    return (await need().request({
      type: 'play-seek',
      index: assertFrameIndex(index),
    })) as PlaybackStatus;
  });
  // A page that released its frame port (last listener left) asks for a new one.
  ipcMain.on(CHANNELS.captureRequestPort, (e) => {
    if (!isTrustedSenderUrl(e.senderFrame?.url ?? '', trustedOrigins())) return;
    if (!senderHasRole(e.sender, ['output'])) return;
    if (e.sender !== live()?.webContents) return; // only the frame consumer (output window)
    host?.attachRenderer();
  });
  installQuitFinalizer(quits, {
    request: (body) => (host ? host.request(body) : Promise.resolve(undefined)),
    dispose: () => host?.dispose(),
  });
  return {
    /** The window whose page consumes the frames (T411: the output window). */
    attachWindow(w: BrowserWindow): void {
      win = w;
      w.webContents.on('did-finish-load', () => host?.attachRenderer());
    },
    /** Another window that only shows the status (T411: the editor). */
    addStatusWindow(w: BrowserWindow): void {
      statusWins.add(w);
      w.on('closed', () => statusWins.delete(w));
    },
    /**
     * F5-7: the `render-riff/remote` plugin on / off (decision 0042 §4): off = the utility drops
     * the phone's remote-control messages. Kept while the utility is stopped and sent when it starts.
     */
    setRemoteEnabled(on: boolean): void {
      if (on === remoteOn) return;
      remoteOn = on;
      if (host) sendRemote(host);
    },
    /** Decision 0042 §4: start the utility (the iPhone module is on) or stop it (off). */
    setEnabled(on: boolean): void {
      if (on && !host) {
        host = makeHost();
        const w = live();
        if (w && !w.webContents.isLoading()) host.attachRenderer();
        if (remoteOn) sendRemote(host);
        sendStatus(offStatus());
        return;
      }
      if (on || !host) return;
      const h = host;
      host = null;
      // a recording in progress is closed first (as on quit), at most 2 s
      const stopped = h.request({ type: 'record-stop' }).then(
        () => undefined,
        () => undefined,
      );
      const timeout = new Promise<void>((r) => setTimeout(r, 2000));
      void Promise.race([stopped, timeout]).then(() => h.dispose());
      sendStatus(offStatus());
    },
  };
}
