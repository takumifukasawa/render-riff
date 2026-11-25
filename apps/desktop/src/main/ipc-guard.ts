import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isTrustedSenderUrl } from '../shared/ipc-validation';

/** Where the app's own page lives (dev server URL, or the packaged renderer file). */
export function trustedOrigins(): { devUrl: string | undefined; rendererFileUrl: string } {
  return {
    devUrl: process.env['ELECTRON_RENDERER_URL'],
    rendererFileUrl: pathToFileURL(join(import.meta.dirname, '../renderer/index.html')).href,
  };
}

/** `ipcMain.handle` that rejects calls from any frame other than the app's own page. */
export function guardedHandle(
  ipc: Pick<IpcMain, 'handle'>,
  channel: string,
  fn: (e: IpcMainInvokeEvent, ...args: never[]) => unknown,
): void {
  ipc.handle(channel, (e, ...args) => {
    const url = e.senderFrame?.url ?? '';
    if (!isTrustedSenderUrl(url, trustedOrigins())) {
      throw new Error(`IPC ${channel} rejected: untrusted sender`);
    }
    return (fn as (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown)(e, ...args);
  });
}
