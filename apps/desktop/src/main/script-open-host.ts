/**
 * SB06: the OS side of "Open in editor": `shell.openPath` (the file's default app), or in e2e
 * builds (unpackaged + RENDER_RIFF_E2E=1) a record on main's global `__renderRiffScriptOpened`
 * (absolute paths) so a test never opens a real app.
 */
import { app, shell } from 'electron';

type E2eGlobals = { __renderRiffScriptOpened?: string[] };

export function scriptOpenHost(): (abs: string) => Promise<void> | void {
  if (!app.isPackaged && process.env['RENDER_RIFF_E2E'] === '1') {
    const g = globalThis as E2eGlobals;
    return (abs) => void (g.__renderRiffScriptOpened ??= []).push(abs);
  }
  return async (abs) => {
    const err = await shell.openPath(abs);
    if (err) console.log(`[scripts] open in editor failed: ${err}`);
  };
}
