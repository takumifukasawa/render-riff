import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAY_SETTINGS,
  isPlaySettings,
  mergePlaySettings,
  parsePlaySettings,
  serializePlaySettings,
} from './play-settings';

describe('Play settings file (P404)', () => {
  it('round-trips; unreadable / wrong shapes are the defaults; unknown keys dropped', () => {
    expect(
      parsePlaySettings(serializePlaySettings({ startStandalone: true, avOffsetMs: 40 })),
    ).toEqual({ startStandalone: true, avOffsetMs: 40 });
    expect(parsePlaySettings('{')).toEqual(DEFAULT_PLAY_SETTINGS);
    expect(parsePlaySettings('{"startStandalone":"yes"}')).toEqual(DEFAULT_PLAY_SETTINGS);
    expect(parsePlaySettings('[]')).toEqual(DEFAULT_PLAY_SETTINGS);
    expect(parsePlaySettings('{"startStandalone":true,"x":1}')).toEqual({
      startStandalone: true,
      avOffsetMs: 0,
    });
    expect(DEFAULT_PLAY_SETTINGS).toEqual({ startStandalone: false, avOffsetMs: 0 });
    expect(isPlaySettings({ startStandalone: false })).toBe(true);
    expect(isPlaySettings(null)).toBe(false);
  });

  it('CA4: avOffsetMs is an integer in [-1000, 1000]; a file from before CA4 reads 0', () => {
    expect(parsePlaySettings('{"startStandalone":false}')).toEqual(DEFAULT_PLAY_SETTINGS);
    expect(parsePlaySettings('{"startStandalone":false,"avOffsetMs":1.5}')).toEqual(
      DEFAULT_PLAY_SETTINGS,
    );
    expect(isPlaySettings({ startStandalone: false, avOffsetMs: 1001 })).toBe(false);
    expect(isPlaySettings({ startStandalone: false, avOffsetMs: -1000 })).toBe(true);
  });

  it('CA4: a change names only the keys it sets; a bad key or value is refused', () => {
    const cur = { startStandalone: true, avOffsetMs: 0 };
    expect(mergePlaySettings(cur, { avOffsetMs: 80 })).toEqual({
      startStandalone: true,
      avOffsetMs: 80,
    });
    expect(mergePlaySettings(cur, { startStandalone: false })).toEqual({
      startStandalone: false,
      avOffsetMs: 0,
    });
    expect(mergePlaySettings(cur, { avOffsetMs: 'x' })).toBeNull();
    expect(mergePlaySettings(cur, { other: 1 })).toBeNull();
    expect(mergePlaySettings(cur, null)).toBeNull();
  });
});
