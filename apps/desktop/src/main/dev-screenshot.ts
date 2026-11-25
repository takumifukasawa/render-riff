import type { BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';

/**
 * Dev hook (never in packaged builds): RENDER_RIFF_SHOT_PATH=<file.png> saves
 * webContents.capturePage() RENDER_RIFF_SHOT_DELAY_MS (default 8000) after the page loaded, then
 * calls `done`. Used to inspect the capture debug view without a visible window.
 */
export interface ShotOptions {
  path: string;
  delayMs: number;
}

export function shotOptionsFrom(
  env: Record<string, string | undefined>,
  isPackaged: boolean,
): ShotOptions | null {
  const path = env['RENDER_RIFF_SHOT_PATH'];
  if (isPackaged || !path) return null;
  const n = Number(env['RENDER_RIFF_SHOT_DELAY_MS']);
  return {
    path,
    delayMs: Number.isFinite(n) && n >= 0 && env['RENDER_RIFF_SHOT_DELAY_MS'] ? n : 8000,
  };
}

export function installDevScreenshot(
  win: BrowserWindow,
  opts: ShotOptions,
  done: () => void,
): void {
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      void win.webContents
        .capturePage()
        .then((img) => writeFile(opts.path, img.toPNG()))
        .then(() => console.log(`[shot] saved ${opts.path}`))
        .catch((e: unknown) => console.log(`[shot] failed ${String(e)}`))
        .finally(done);
    }, opts.delayMs);
  });
}
