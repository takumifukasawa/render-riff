import { describe, expect, it } from 'vitest';
import { shotOptionsFrom } from './dev-screenshot';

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
