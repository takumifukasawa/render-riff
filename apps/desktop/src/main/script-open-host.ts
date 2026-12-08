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
    // RB01: a failure is thrown, so the editor's Console says it (openScriptFile)
    const err = await shell.openPath(abs);
    if (err) throw new Error(err);
  };
}
