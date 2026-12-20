import { describe, expect, it } from 'vitest';
import {
  createGameViewPrefsStore,
  DEFAULT_GAME_VIEW_PREFS,
  GAME_VIEW_PREFS_KEY,
  GAME_VIEW_SIZES,
  parseGameViewPrefs,
  previewRenderOf,
  setGameViewPrefs,
} from './game-view-prefs';

const memory = () => {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
};

describe('Game view preferences (GV01)', () => {
  it('menu: iPhone (default), Free Aspect, 16:9, 9:16, 4:3, 1920x1080, 1080x1920', () => {
    expect(GAME_VIEW_SIZES.map((e) => e.id)).toEqual([
      'iphone',
      'free',
      '16:9',
      '9:16',
      '4:3',
      '1920x1080',
      '1080x1920',
    ]);
    expect(DEFAULT_GAME_VIEW_PREFS).toMatchObject({ size: 'iphone', scale: 0 });
  });

  it('the choice survives a restart (a new store on the same storage); not the scene document', () => {
    const s = memory();
    const a = createGameViewPrefsStore(s);
    setGameViewPrefs(a, { size: '16:9', scale: 2 });
    expect(JSON.parse(s.m.get(GAME_VIEW_PREFS_KEY)!)).toEqual({
      version: 1,
      size: '16:9',
      scale: 2,
    });
    const b = createGameViewPrefsStore(s); // the editor restarted
    expect(b.state).toEqual({ version: 1, size: '16:9', scale: 2 });
  });

  it('bad values fall back to the default', () => {
    expect(parseGameViewPrefs('{')).toBe(DEFAULT_GAME_VIEW_PREFS);
    expect(parseGameViewPrefs(JSON.stringify({ version: 2, size: 'free' }))).toBe(
      DEFAULT_GAME_VIEW_PREFS,
    );
    expect(parseGameViewPrefs(JSON.stringify({ version: 1, size: '21:9', scale: 99 }))).toEqual(
      DEFAULT_GAME_VIEW_PREFS,
    );
  });

  it('what the output is asked to render', () => {
    const tab = { width: 1000, height: 1000 };
    expect(previewRenderOf('iphone', tab)).toBeNull();
    expect(previewRenderOf('free', tab)).toEqual({ width: 1000, height: 1000, exact: true });
    expect(previewRenderOf('16:9', tab)).toEqual({ width: 1000, height: 563, exact: false });
    expect(previewRenderOf('9:16', tab)).toEqual({ width: 563, height: 1000, exact: false });
    expect(previewRenderOf('1920x1080', tab)).toEqual({ width: 1920, height: 1080, exact: true });
    expect(previewRenderOf('1080x1920', null)).toEqual({ width: 1080, height: 1920, exact: true });
  });
});
