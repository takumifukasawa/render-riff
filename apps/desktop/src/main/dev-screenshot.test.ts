import { describe, expect, it } from 'vitest';
import { shotOptionsFrom, timedShotsFrom } from './dev-screenshot';

describe('shotOptionsFrom', () => {
  it('is off without the env or when packaged', () => {
    expect(shotOptionsFrom({}, false)).toBeNull();
    expect(shotOptionsFrom({ RENDER_RIFF_SHOT_PATH: '/x.png' }, true)).toBeNull();
  });
  it('parses path and delay', () => {
    expect(shotOptionsFrom({ RENDER_RIFF_SHOT_PATH: '/x.png' }, false)).toEqual({
      path: '/x.png',
      delayMs: 8000,
    });
    expect(
      shotOptionsFrom({ RENDER_RIFF_SHOT_PATH: '/x.png', RENDER_RIFF_SHOT_DELAY_MS: '500' }, false)
        ?.delayMs,
    ).toBe(500);
  });
});

describe('timedShotsFrom', () => {
  it('is off without the env or when packaged', () => {
    expect(timedShotsFrom({}, false)).toBeNull();
    expect(timedShotsFrom({ RENDER_RIFF_SHOTS: '/a.png@1' }, true)).toBeNull();
  });
  it('parses path@delay pairs, ignores malformed ones, quits after the last shot', () => {
    const r = timedShotsFrom(
      { RENDER_RIFF_SHOTS: '/a.png@10000,bad,/b dir/c.png@25000,/d.png@x' },
      false,
    );
    expect(r?.shots).toEqual([
      { path: '/a.png', delayMs: 10000 },
      { path: '/b dir/c.png', delayMs: 25000 },
    ]);
    expect(r?.quitAfterMs).toBe(26000);
    expect(
      timedShotsFrom({ RENDER_RIFF_SHOTS: '/a.png@100', RENDER_RIFF_SHOT_QUIT_MS: '5000' }, false)
        ?.quitAfterMs,
    ).toBe(5100);
  });
});
