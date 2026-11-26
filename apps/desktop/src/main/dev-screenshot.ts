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

/** One entry of RENDER_RIFF_SHOTS (`<png>@<ms after load>,...`). */
export interface TimedShot {
  path: string;
  delayMs: number;
}

/**
 * Dev hook for several shots in one run (S08): RENDER_RIFF_SHOTS="/a.png@10000,/b.png@25000" saves
 * each at its delay after the page loaded; the app quits RENDER_RIFF_SHOT_QUIT_MS (default 1000)
 * after the last one. Malformed entries are ignored. Never in packaged builds.
 */
export function timedShotsFrom(
  env: Record<string, string | undefined>,
  isPackaged: boolean,
): { shots: TimedShot[]; quitAfterMs: number } | null {
  const raw = env['RENDER_RIFF_SHOTS'];
  if (isPackaged || !raw) return null;
  const shots: TimedShot[] = [];
  for (const part of raw.split(',')) {
    const at = part.lastIndexOf('@');
    const delayMs = Number(part.slice(at + 1));
    if (at > 0 && Number.isFinite(delayMs) && delayMs >= 0) {
      shots.push({ path: part.slice(0, at), delayMs });
    }
  }
  if (shots.length === 0) return null;
  const last = Math.max(...shots.map((s) => s.delayMs));
  const q = Number(env['RENDER_RIFF_SHOT_QUIT_MS']);
  const extra = env['RENDER_RIFF_SHOT_QUIT_MS'] && Number.isFinite(q) && q >= 0 ? q : 1000;
  return { shots, quitAfterMs: last + extra };
}

export function installTimedShots(
  win: BrowserWindow,
  cfg: { shots: TimedShot[]; quitAfterMs: number },
  done: () => void,
): void {
  win.webContents.once('did-finish-load', () => {
    for (const s of cfg.shots) {
      setTimeout(() => {
        void win.webContents
          .capturePage()
          .then((img) => writeFile(s.path, img.toPNG()))
          .then(() => console.log(`[shot] saved ${s.path} at +${s.delayMs} ms`))
          .catch((e: unknown) => console.log(`[shot] failed ${String(e)}`));
      }, s.delayMs);
    }
    setTimeout(done, cfg.quitAfterMs);
  });
}
