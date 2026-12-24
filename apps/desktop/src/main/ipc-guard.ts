import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppRole } from '../shared/app-windows';
import { isTrustedSenderUrl } from '../shared/ipc-validation';
import { rendererDevUrl } from './renderer-dev-url';

/** Where the app's own page lives (dev server URL, or the packaged renderer file). */
export function trustedOrigins(): { devUrl: string | undefined; rendererFileUrl: string } {
  return {
    devUrl: rendererDevUrl(),
    rendererFileUrl: pathToFileURL(join(import.meta.dirname, '../renderer/index.html')).href,
  };
}

/**
 * Which app window (output / editor) each webContents is. Set by main when it creates the window
 * (never derived from the page URL: `?role=` is the page's own claim), so the role of a sender
 * cannot be forged by the renderer.
 */
const senderRoles = new WeakMap<object, AppRole>();

export function registerSenderRole(sender: object, role: AppRole): void {
  senderRoles.set(sender, role);
}

/** True when `sender` is a window of one of `roles` (an unregistered sender is never allowed). */
export function senderHasRole(sender: object, roles: readonly AppRole[]): boolean {
  const r = senderRoles.get(sender);
  return r !== undefined && roles.includes(r);
}

/**
 * `ipcMain.handle` that rejects calls from any frame other than the app's own page and, when
 * `roles` is given, from any window other than those roles (the editor is protocol messages only:
 * decision 0011 #2; the output window owns the compiler, last-good and capture frame port).
 */
export function guardedHandle(
  ipc: Pick<IpcMain, 'handle'>,
  channel: string,
  fn: (e: IpcMainInvokeEvent, ...args: never[]) => unknown,
  roles?: readonly AppRole[],
): void {
  ipc.handle(channel, (e, ...args) => {
    const url = e.senderFrame?.url ?? '';
    if (!isTrustedSenderUrl(url, trustedOrigins())) {
      throw new Error(`IPC ${channel} rejected: untrusted sender`);
    }
    if (roles && !senderHasRole(e.sender, roles)) {
      throw new Error(`IPC ${channel} rejected: not available to this window`);
    }
    return (fn as (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown)(e, ...args);
  });
}

/**
 * `ipcMain.on` (fire-and-forget messages) for the app windows only: a message from any other frame
 * or an unregistered sender is dropped; `fn` gets the sender's window role (AI01: the external
 * API's replies are matched to the window the call went to).
 */
export function guardedOn(
  ipc: Pick<IpcMain, 'on'>,
  channel: string,
  fn: (role: AppRole, ...args: unknown[]) => void,
): void {
  ipc.on(channel, (e, ...args) => {
    const url = e.senderFrame?.url ?? '';
    if (!isTrustedSenderUrl(url, trustedOrigins())) return;
    const role = senderRoles.get(e.sender);
    if (role === undefined) return;
    fn(role, ...args);
  });
}
