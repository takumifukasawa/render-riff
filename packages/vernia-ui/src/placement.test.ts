import { describe, expect, it } from 'vitest';
import { clampToView, placeBeside, placePopover } from './placement';

describe('popover placement', () => {
  const view = { width: 800, height: 600 };
  const size = { width: 200, height: 220 };
  it('opens below the anchor, left edges aligned', () => {
    const anchor = { left: 100, top: 100, width: 18, height: 18 };
    expect(placePopover(anchor, size, view)).toEqual({ left: 100, top: 122 });
  });
  it('flips above when it does not fit below', () => {
    const anchor = { left: 100, top: 500, width: 18, height: 18 };
    expect(placePopover(anchor, size, view)).toEqual({ left: 100, top: 276 });
  });
  it('stays inside the viewport on every side', () => {
    const right = placePopover({ left: 780, top: 10, width: 18, height: 18 }, size, view);
    expect(right.left).toBe(800 - 200 - 8);
    const tall = placePopover(
      { left: 0, top: 300, width: 18, height: 18 },
      { width: 200, height: 590 },
      view,
    );
    expect(tall.top).toBeGreaterThanOrEqual(8);
    expect(tall.left).toBe(8);
  });
});

describe('placeBeside', () => {
  const knob = { left: 100, top: 100, width: 20, height: 20 };
  it('goes right of the anchor when it fits', () => {
    expect(placeBeside(knob, 40, 800, 3, 8)).toEqual({ left: 123, side: 'right' });
  });
  it('flips left when the right does not fit', () => {
    expect(placeBeside({ ...knob, left: 760 }, 40, 800, 3, 8)).toEqual({ left: 717, side: 'left' });
  });
  it('stays right, clamped, when neither side fits', () => {
    expect(placeBeside({ ...knob, left: 20, width: 760 }, 40, 800, 3, 8)).toEqual({
      left: 752,
      side: 'right',
    });
  });
});

describe('clampToView', () => {
  it('keeps the span inside the margins', () => {
    expect(clampToView(-5, 10, 100, 4)).toBe(4);
    expect(clampToView(95, 10, 100, 4)).toBe(86);
    expect(clampToView(50, 10, 100, 4)).toBe(50);
  });
});
