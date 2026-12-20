import { app, ipcMain, MessageChannelMain, utilityProcess, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import type {
  CaptureCandidate,
  PlaybackStatus,
  RecordingInfo,
  RecordingStatus,
} from '../shared/capture';
import { CHANNELS } from '../shared/channels';
import {
  assertCaptureTarget,
  assertFrameIndex,
  assertMaxSeconds,
  assertRecordingFile,
  assertStreamSettings,
} from '../shared/ipc-validation';
import { createCaptureHost, type CaptureUtilityHandle } from './capture-host';
import { installQuitFinalizer } from './capture-quit';
import { guardedHandle, senderHasRole, trustedOrigins } from './ipc-guard';
import { isTrustedSenderUrl } from '../shared/ipc-validation';

export function recordingsDir(): string {
  return join(app.getPath('userData'), 'recordings');
}

function forkCaptureUtility(): CaptureUtilityHandle {
  // The utility has no `app`; it gets the recordings directory as an argument.
  const child = utilityProcess.fork(
    join(import.meta.dirname, 'capture.js'),
    [`--recordings-dir=${recordingsDir()}`],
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
 * utility restart).
 */
export function setupCapture() {
  let win: BrowserWindow | null = null;
  const live = () => (win && !win.isDestroyed() ? win : null);
  /** T411: the editor shows the capture status too (frames go to the output window only). */
  const statusWins = new Set<BrowserWindow>();
  const host = createCaptureHost(forkCaptureUtility, {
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
    onStatus: (s) => {
      live()?.webContents.send(CHANNELS.captureStatus, s);
      for (const w of [...statusWins]) {
        if (w.isDestroyed()) statusWins.delete(w);
        else if (w !== win) w.webContents.send(CHANNELS.captureStatus, s);
      }
    },
  });
  guardedHandle(ipcMain, CHANNELS.captureList, async (_e, opts: unknown) => {
    const includeWifi =
      typeof opts === 'object' &&
      opts !== null &&
      (opts as { includeWifi?: unknown }).includeWifi === true;
    return (await host.request({ type: 'list', includeWifi })) as CaptureCandidate[];
  });
  guardedHandle(ipcMain, CHANNELS.captureConnect, async (_e, target: unknown) => {
    await host.request({ type: 'connect', target: assertCaptureTarget(target) });
  });
  guardedHandle(ipcMain, CHANNELS.captureDisconnect, async () => {
    await host.request({ type: 'disconnect' });
  });
  guardedHandle(ipcMain, CHANNELS.captureConfigure, async (_e, settings: unknown) => {
    await host.request({ type: 'configure', settings: assertStreamSettings(settings) });
  });
  guardedHandle(ipcMain, CHANNELS.captureRecordStart, async (_e, opts: unknown) => {
    const o = (typeof opts === 'object' && opts !== null ? opts : {}) as { maxSeconds?: unknown };
    const maxSeconds = assertMaxSeconds(o.maxSeconds);
    return (await host.request({ type: 'record-start', maxSeconds })) as RecordingStatus;
  });
  guardedHandle(ipcMain, CHANNELS.captureRecordStop, async () => {
    return (await host.request({ type: 'record-stop' })) as RecordingStatus;
  });
  guardedHandle(ipcMain, CHANNELS.captureRecordings, async () => {
    return (await host.request({ type: 'recordings-list' })) as RecordingInfo[];
  });
  guardedHandle(ipcMain, CHANNELS.capturePlay, async (_e, req: unknown) => {
    const o = (typeof req === 'object' && req !== null ? req : {}) as {
      file?: unknown;
      loop?: unknown;
    };
    const file = assertRecordingFile(o.file);
    return (await host.request({ type: 'play', file, loop: o.loop === true })) as PlaybackStatus;
  });
  guardedHandle(ipcMain, CHANNELS.capturePlayStop, async () => {
    return (await host.request({ type: 'play-stop' })) as PlaybackStatus;
  });
  guardedHandle(ipcMain, CHANNELS.capturePlayPause, async (_e, paused: unknown) => {
    return (await host.request({ type: 'play-pause', paused: paused === true })) as PlaybackStatus;
  });
  guardedHandle(ipcMain, CHANNELS.capturePlaySeek, async (_e, index: unknown) => {
    return (await host.request({
      type: 'play-seek',
      index: assertFrameIndex(index),
    })) as PlaybackStatus;
  });
  // A page that released its frame port (last listener left) asks for a new one.
  ipcMain.on(CHANNELS.captureRequestPort, (e) => {
    if (!isTrustedSenderUrl(e.senderFrame?.url ?? '', trustedOrigins())) return;
    if (!senderHasRole(e.sender, ['output'])) return;
    if (e.sender !== live()?.webContents) return; // only the frame consumer (output window)
    host.attachRenderer();
  });
  installQuitFinalizer(app, host);
  return {
    /** The window whose page consumes the frames (T411: the output window). */
    attachWindow(w: BrowserWindow): void {
      win = w;
      w.webContents.on('did-finish-load', () => host.attachRenderer());
    },
    /** Another window that only shows the status (T411: the editor). */
    addStatusWindow(w: BrowserWindow): void {
      statusWins.add(w);
      w.on('closed', () => statusWins.delete(w));
    },
  };
}
