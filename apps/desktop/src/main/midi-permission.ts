// Electron permission policy for Web MIDI. Only plain 'midi' (no sysex) and only for this app's
// own renderer origin (dev server URL, or the packaged file:// page). Everything else is denied
// by the handlers below, as before.
import type { Session } from 'electron';

export function isAppOrigin(origin: string, devUrl: string | undefined): boolean {
  if (origin === 'file://' || origin === 'file:///' || origin.startsWith('file://')) return true;
  if (!devUrl) return false;
  try {
    return new URL(origin).origin === new URL(devUrl).origin;
  } catch {
    return false;
  }
}

export function isMidiAllowed(permission: string, origin: string, devUrl?: string): boolean {
  return permission === 'midi' && isAppOrigin(origin, devUrl);
}

/** Install on a session. Other permissions keep Electron's default behavior being denied here. */
export function installMidiPermission(ses: Session, devUrl: string | undefined): void {
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    isMidiAllowed(permission, requestingOrigin, devUrl),
  );
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    callback(isMidiAllowed(permission, wc.getURL(), devUrl));
  });
}
