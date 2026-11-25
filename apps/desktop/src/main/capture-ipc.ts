import { app, ipcMain, MessageChannelMain, utilityProcess, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import type { CaptureCandidate } from '../shared/capture';
import { CHANNELS } from '../shared/channels';
import { assertCaptureTarget } from '../shared/ipc-validation';
import { createCaptureHost, type CaptureUtilityHandle } from './capture-host';
import { guardedHandle } from './ipc-guard';

function forkCaptureUtility(): CaptureUtilityHandle {
  const child = utilityProcess.fork(join(import.meta.dirname, 'capture.js'), [], {
    serviceName: 'render-riff-capture',
  });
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
    onStatus: (s) => live()?.webContents.send(CHANNELS.captureStatus, s),
  });
  guardedHandle(ipcMain, CHANNELS.captureList, async () => {
    return (await host.request({ type: 'list' })) as CaptureCandidate[];
  });
  guardedHandle(ipcMain, CHANNELS.captureConnect, async (_e, target: unknown) => {
    await host.request({ type: 'connect', target: assertCaptureTarget(target) });
  });
  guardedHandle(ipcMain, CHANNELS.captureDisconnect, async () => {
    await host.request({ type: 'disconnect' });
  });
  app.on('before-quit', () => host.dispose());
  return {
    attachWindow(w: BrowserWindow): void {
      win = w;
      w.webContents.on('did-finish-load', () => host.attachRenderer());
    },
  };
}
