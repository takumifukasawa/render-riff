import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAY_SETTINGS,
  isPlaySettings,
  parsePlaySettings,
  serializePlaySettings,
} from './play-settings';

describe('Play settings file (P404)', () => {
  it('round-trips; unreadable / wrong shapes are the defaults; unknown keys dropped', () => {
    expect(parsePlaySettings(serializePlaySettings({ startStandalone: true }))).toEqual({
      startStandalone: true,
    });
    expect(parsePlaySettings('{')).toEqual(DEFAULT_PLAY_SETTINGS);
    expect(parsePlaySettings('{"startStandalone":"yes"}')).toEqual(DEFAULT_PLAY_SETTINGS);
    expect(parsePlaySettings('[]')).toEqual(DEFAULT_PLAY_SETTINGS);
    expect(parsePlaySettings('{"startStandalone":true,"x":1}')).toEqual({ startStandalone: true });
    expect(DEFAULT_PLAY_SETTINGS.startStandalone).toBe(false);
    expect(isPlaySettings({ startStandalone: false })).toBe(true);
    expect(isPlaySettings(null)).toBe(false);
  });
});
