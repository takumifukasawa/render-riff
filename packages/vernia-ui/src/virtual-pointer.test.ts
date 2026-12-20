import { describe, expect, it } from 'vitest';
import { moveVirtualPointer, startVirtualPointer } from './virtual-pointer';

describe('virtual pointer (Shift / Alt on absolute picks)', () => {
  const box = { left: 0, top: 0, width: 100, height: 100 };
  it('follows the pointer at x1 until a key changes the factor', () => {
    let vp = startVirtualPointer({ x: 10, y: 10 });
    vp = moveVirtualPointer(vp, { x: 20, y: 30 }, 1, box);
    expect(vp.eff).toEqual({ x: 20, y: 30 });
    vp = moveVirtualPointer(vp, { x: 40, y: 30 }, 0.1, box);
    expect(vp.eff.x).toBeCloseTo(22);
    expect(vp.relative).toBe(true);
    // releasing the key stays relative: no jump back to the pointer
    vp = moveVirtualPointer(vp, { x: 50, y: 30 }, 1, box);
    expect(vp.eff.x).toBeCloseTo(32);
  });
  it('Shift moves x10 and stays inside the box', () => {
    let vp = startVirtualPointer({ x: 50, y: 50 });
    vp = moveVirtualPointer(vp, { x: 52, y: 50 }, 10, box);
    expect(vp.eff.x).toBeCloseTo(70);
    vp = moveVirtualPointer(vp, { x: 60, y: 50 }, 10, box);
    expect(vp.eff.x).toBe(100);
  });
});
