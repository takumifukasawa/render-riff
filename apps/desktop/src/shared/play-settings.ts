/**
 * P404 Play settings (decision 0015 Q110): app-wide, persisted by main in
 * `<userData>/play-settings.json` (also in background mode: the e2e / agent runs use their own
 * `--user-data-dir`). Pure (no fs): main validates with it, the editor reads it.
 *
 * - `startStandalone`: a show machine starts in Play Standalone (the output window shown on its
 *   display and the world playing) instead of Edit with the output window hidden.
 */
export const PLAY_SETTINGS_FILE = 'play-settings.json';

export type PlaySettings = {
  startStandalone: boolean;
};

export const DEFAULT_PLAY_SETTINGS: PlaySettings = { startStandalone: false };

export function isPlaySettings(v: unknown): v is PlaySettings {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  return typeof (v as Record<string, unknown>)['startStandalone'] === 'boolean';
}

/** The file's text -> settings; anything unreadable = the defaults. Only known keys are kept. */
export function parsePlaySettings(text: string): PlaySettings {
  try {
    const v: unknown = JSON.parse(text);
    return isPlaySettings(v) ? { startStandalone: v.startStandalone } : DEFAULT_PLAY_SETTINGS;
  } catch {
    return DEFAULT_PLAY_SETTINGS;
  }
}

export const serializePlaySettings = (s: PlaySettings): string =>
  JSON.stringify({ startStandalone: s.startStandalone }, null, 2);
