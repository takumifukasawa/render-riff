import { describe, expect, it } from 'vitest';
import { activeRectOf } from '../dyn-res';
import { activeSizeOf, isFullRect, scaleActive, setActiveViewport } from './active';
import { fakeEncoder } from '../testing/fake-gpu';

describe('active rect helpers (T419b)', () => {
  it('full rect gives the texture size exactly (off = identical)', () => {
    for (const [w, tw] of [
      [256, 128],
      [255, 128],
      [1920, 960],
      [7, 1],
    ] as const)
      expect(scaleActive(w, w, tw)).toBe(tw);
    const r = activeRectOf({ width: 255, height: 143 });
    expect(activeSizeOf(r, { width: 255, height: 143 }, { width: 128, height: 72 })).toEqual({
      width: 128,
      height: 72,
    });
    expect(isFullRect(r, { width: 255, height: 143 })).toBe(true);
  });

  it('half scale maps a 256x144 view onto 128x72 and its half-res targets onto 64x36', () => {
    const render = { width: 256, height: 144 };
    const r = activeRectOf(render, 0.5);
    expect(r).toEqual({ x: 0, y: 0, width: 128, height: 72 });
    expect(isFullRect(r, render)).toBe(false);
    expect(activeSizeOf(r, render, render)).toEqual({ width: 128, height: 72 });
    expect(activeSizeOf(r, render, { width: 128, height: 72 })).toEqual({ width: 64, height: 36 });
    // never below 1 px, never above the texture
    expect(scaleActive(1, 256, 2)).toBe(1);
    expect(scaleActive(300, 256, 2)).toBe(2);
  });

  it('setActiveViewport sets viewport and scissor', () => {
    const enc = fakeEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [] });
    setActiveViewport(pass, { width: 128, height: 72 });
    expect(enc.log.viewports).toEqual(['viewport 128x72', 'scissor 128x72']);
  });
});
