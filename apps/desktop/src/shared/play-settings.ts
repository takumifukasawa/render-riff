/**
 * P404 Play settings (decision 0015 Q110): app-wide, persisted by main in
 * `<userData>/play-settings.json` (also in background mode: the e2e / agent runs use their own
 * `--user-data-dir`). Pure (no fs): main validates with it, the editor reads it.
 *
 * - `startStandalone`: a show machine starts in Play Standalone (the output window shown on its
 *   display and the world playing) instead of Edit with the output window hidden.
 * - `avOffsetMs` (CA4, decision 0037 §3.10, U7): the A/V sync offset in ms, added to the
 *   audio clock's heard time (the picture shows the sound heard that much later): a projector / capture chain that shows the picture late is
 *   matched by a positive value. Integer in [-1000, 1000], default 0. The output reads it.
 */
export const PLAY_SETTINGS_FILE = 'play-settings.json';

export type PlaySettings = {
  startStandalone: boolean;
  avOffsetMs: number;
};

export const MIN_AV_OFFSET_MS = -1000;
export const MAX_AV_OFFSET_MS = 1000;

export const DEFAULT_PLAY_SETTINGS: PlaySettings = { startStandalone: false, avOffsetMs: 0 };

/** A valid A/V offset (ms): an integer in [-1000, 1000]. */
export const isAvOffsetMs = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= MIN_AV_OFFSET_MS && v <= MAX_AV_OFFSET_MS;

/** A settings object; `avOffsetMs` may be absent (a file from before CA4: 0). */
export function isPlaySettings(v: unknown): v is PlaySettings {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r['startStandalone'] === 'boolean' &&
    (r['avOffsetMs'] === undefined || isAvOffsetMs(r['avOffsetMs']))
  );
}

/** Only the known keys, with the defaults filled in. */
const known = (v: PlaySettings): PlaySettings => ({
  startStandalone: v.startStandalone,
  avOffsetMs: v.avOffsetMs ?? 0,
});

/** The file's text -> settings; anything unreadable = the defaults. Only known keys are kept. */
export function parsePlaySettings(text: string): PlaySettings {
  try {
    const v: unknown = JSON.parse(text);
    return isPlaySettings(v) ? known(v) : DEFAULT_PLAY_SETTINGS;
  } catch {
    return DEFAULT_PLAY_SETTINGS;
  }
}

/** A settings change from the editor: every key optional, the rest kept from `current`. */
export function mergePlaySettings(current: PlaySettings, patch: unknown): PlaySettings | null {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return null;
  const r = patch as Record<string, unknown>;
  const next = { ...current };
  for (const k of Object.keys(r)) {
    if (k === 'startStandalone' && typeof r[k] === 'boolean') next.startStandalone = r[k];
    else if (k === 'avOffsetMs' && isAvOffsetMs(r[k])) next.avOffsetMs = r[k];
    else return null;
  }
  return next;
}

export const serializePlaySettings = (s: PlaySettings): string => JSON.stringify(known(s), null, 2);
