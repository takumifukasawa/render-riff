import { app } from 'electron';

/**
 * MS1: the dev server the windows load (`ELECTRON_RENDERER_URL`, set by electron-vite); undefined:
 * the built page. A packaged app ignores the variable: whoever sets its environment must not be
 * able to load another page with the preload and pass it off as the app's own to the IPC checks.
 */
export const rendererDevUrl = (): string | undefined =>
  app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
