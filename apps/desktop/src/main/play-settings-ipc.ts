import { app, ipcMain } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHANNELS } from '../shared/channels';
import {
  DEFAULT_PLAY_SETTINGS,
  PLAY_SETTINGS_FILE,
  isPlaySettings,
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
  current = { startStandalone: s.startStandalone };
  try {
    const tmp = `${file()}.tmp`;
    writeFileSync(tmp, serializePlaySettings(current));
    renameSync(tmp, file());
  } catch (e) {
    console.log(`[play] could not save the settings: ${String(e)}`);
  }
}

export function registerPlaySettingsIpc(): void {
  guardedHandle(ipcMain, CHANNELS.playSettingsGet, (): PlaySettings => loadPlaySettings(), [
    'editor',
  ]);
  guardedHandle(
    ipcMain,
    CHANNELS.playSettingsSet,
    (_e, s: unknown): PlaySettings => {
      if (!isPlaySettings(s)) throw new Error('invalid play settings');
      savePlaySettings(s);
      return loadPlaySettings();
    },
    ['editor'],
  );
}
