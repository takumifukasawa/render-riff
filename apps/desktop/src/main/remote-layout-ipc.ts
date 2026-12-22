import { ipcMain, type BrowserWindow } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { RemoteLayoutState } from '../shared/remote/layout';
import { guardedHandle } from './ipc-guard';

/**
 * F5-3b: the output window reads the iPhone remote layout (`remote-layout:get`) and gets each new
 * one (`remote-layout:changed`, `pushRemoteLayout` from the layout host's `onChange`). Output only.
 */
export function registerRemoteLayoutIpc(get: () => RemoteLayoutState): void {
  guardedHandle(ipcMain, CHANNELS.remoteLayoutGet, (): RemoteLayoutState => get(), ['output']);
}

export function pushRemoteLayout(output: BrowserWindow | null, s: RemoteLayoutState): void {
  if (output && !output.webContents.isDestroyed())
    output.webContents.send(CHANNELS.remoteLayoutChanged, s);
}
