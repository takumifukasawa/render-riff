import { describe, expect, it } from 'vitest';
import { isBackgroundMode, windowOptionsFor } from './window-options';

describe('windowOptionsFor', () => {
  it('foreground (default): shows immediately, throttling untouched', () => {
    const o = windowOptionsFor({});
    expect(o.show).toBe(true);
    expect(o.backgroundThrottling).toBe(true);
    expect(o.showInactiveOnReady).toBe(false);
  });
  it('background: hidden until ready, shown inactive, no throttling', () => {
    const o = windowOptionsFor({ RENDER_RIFF_BACKGROUND: '1' });
    expect(o.show).toBe(false);
    expect(o.backgroundThrottling).toBe(false);
    expect(o.showInactiveOnReady).toBe(true);
  });
  it('only "1" enables background mode', () => {
    expect(isBackgroundMode({ RENDER_RIFF_BACKGROUND: '0' })).toBe(false);
    expect(isBackgroundMode({ RENDER_RIFF_BACKGROUND: '' })).toBe(false);
    expect(isBackgroundMode({ RENDER_RIFF_BACKGROUND: '1' })).toBe(true);
  });
});
