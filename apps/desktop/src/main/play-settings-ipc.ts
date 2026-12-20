import { app, ipcMain } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHANNELS } from '../shared/channels';
import type { BrowserWindow } from 'electron';
import {
  DEFAULT_PLAY_SETTINGS,
  PLAY_SETTINGS_FILE,
  mergePlaySettings,
  parsePlaySettings,
  serializePlaySettings,
  type PlaySettings,
} from '../shared/play-settings';
import { guardedHandle } from './ipc-guard';

/**
 * P404: the Play settings (`<userData>/play-settings.json`, shared/play-settings.ts). Read once at
 * start (main decides whether the output window is shown at launch: "start in Play Standalone"),
 * changed by the editor (written atomically: temp file + rename). Editor role only.
 */
const file = () => join(app.getPath('userData'), PLAY_SETTINGS_FILE);

let current: PlaySettings | null = null;

export function loadPlaySettings(): PlaySettings {
  if (current) return current;
  try {
    current = parsePlaySettings(readFileSync(file(), 'utf8'));
  } catch {
    current = DEFAULT_PLAY_SETTINGS;
  }
  return current;
}

function savePlaySettings(s: PlaySettings): void {
  current = { startStandalone: s.startStandalone, avOffsetMs: s.avOffsetMs };
  try {
    const tmp = `${file()}.tmp`;
    writeFileSync(tmp, serializePlaySettings(current));
    renameSync(tmp, file());
  } catch (e) {
    console.log(`[play] could not save the settings: ${String(e)}`);
  }
}

/**
 * `output()`: the output window (CA4: it gets `play-settings:changed` for the A/V offset; it reads
 * the settings, the editor changes them: a change names only the keys it sets).
 */
export function registerPlaySettingsIpc(output: () => BrowserWindow | null): void {
  guardedHandle(ipcMain, CHANNELS.playSettingsGet, (): PlaySettings => loadPlaySettings(), [
    'editor',
    'output',
  ]);
  guardedHandle(
    ipcMain,
    CHANNELS.playSettingsSet,
    (_e, patch: unknown): PlaySettings => {
      const next = mergePlaySettings(loadPlaySettings(), patch);
      if (!next) throw new Error('invalid play settings');
      savePlaySettings(next);
      const s = loadPlaySettings();
      const w = output();
      if (w && !w.webContents.isDestroyed()) w.webContents.send(CHANNELS.playSettingsChanged, s);
      return s;
    },
    ['editor'],
  );
}
