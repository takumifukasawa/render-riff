import { describe, expect, it } from 'vitest';
import { placePopup, pointRect } from './position';

const vp = { width: 800, height: 600 };
describe('placePopup', () => {
  const size = { width: 100, height: 200 };
  it('goes below the anchor when it fits', () => {
    const p = placePopup({ left: 50, top: 50, width: 80, height: 24 }, size, vp);
    expect(p).toMatchObject({ left: 50, top: 76, side: 'bottom' });
  });
  it('flips above when there is no room below, and stays inside the window', () => {
    const p = placePopup({ left: 760, top: 560, width: 80, height: 24 }, size, vp);
    expect(p.side).toBe('top');
    expect(p.top).toBe(560 - 2 - 200);
    expect(p.left).toBe(800 - 100 - 4);
  });
  it('prefers top for a tooltip and reports the anchor width for a select list', () => {
    const t = placePopup(
      { left: 100, top: 300, width: 40, height: 24 },
      { width: 50, height: 20 },
      vp,
      { side: 'top' },
    );
    expect(t.side).toBe('top');
    const s = placePopup({ left: 10, top: 10, width: 140, height: 24 }, size, vp, {
      minWidthOfAnchor: true,
    });
    expect(s.minWidth).toBe(140);
  });
  it('a point is a zero-size anchor', () => {
    expect(pointRect(5, 6)).toEqual({ left: 5, top: 6, width: 0, height: 0 });
  });
});
