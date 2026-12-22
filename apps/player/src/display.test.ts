import { describe, expect, it } from 'vitest';
import { playerCanvasLayout } from './display';

describe('playerCanvasLayout', () => {
  it('keeps a fixed preset aspect (16:9) inside the window, centred', () => {
    const l = playerCanvasLayout({ width: 1000, height: 1000 }, 1, '1080p');
    expect(l).toMatchObject({ width: 1000, height: 562, left: 0, top: 219, scale: 1 });
    expect(l.pixels).toEqual({ width: 1000, height: 562 });
  });
  it('pillarboxes a wide window', () => {
    const l = playerCanvasLayout({ width: 2000, height: 900 }, 2, '720p');
    expect(l).toMatchObject({ width: 1600, height: 900, left: 200, top: 0, scale: 1 });
    expect(l.pixels).toEqual({ width: 3200, height: 1800 });
  });
  it('native fills the window', () => {
    expect(playerCanvasLayout({ width: 800, height: 600 }, 1, 'native')).toMatchObject({
      width: 800,
      height: 600,
      left: 0,
      top: 0,
    });
  });
  it('caps devicePixelRatio at 2 (smaller layout, scaled up)', () => {
    const l = playerCanvasLayout({ width: 1600, height: 900 }, 3, '1080p');
    expect(l.scale).toBe(1.5);
    expect(l.pixels).toEqual({ width: 3200, height: 1800 });
  });
});
