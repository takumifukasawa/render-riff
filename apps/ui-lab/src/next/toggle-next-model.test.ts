import { describe, expect, it } from 'vitest';
import {
  applyStroke,
  easeToward,
  gestureAxis,
  inStroke,
  knobBox,
  knobPos,
  rowAtY,
  smoothVelocity,
  strokeRange,
  stretchFactor,
  swipeState,
} from './toggle-next-model';

describe('toggle gestures (UL2d)', () => {
  it('commits to the larger axis once past the threshold', () => {
    expect(gestureAxis(2, 1, 3)).toBeNull();
    expect(gestureAxis(4, 1, 3)).toBe('x');
    expect(gestureAxis(-1, -5, 3)).toBe('y');
    expect(gestureAxis(3, 3, 3)).toBe('x');
  });

  it('a swipe sets the state by direction, whatever the value was', () => {
    expect(swipeState(1, 3)).toBeNull();
    expect(swipeState(5, 3)).toBe(true);
    expect(swipeState(-5, 3)).toBe(false);
    // back and forth before the release: the last direction wins
    expect(swipeState(-2, 3)).toBeNull();
  });

  it('the knob starts at the value and follows the pointer within the track', () => {
    expect(knobPos(false, 0, 10)).toBe(0);
    expect(knobPos(true, 0, 10)).toBe(1);
    expect(knobPos(false, 5, 10)).toBe(0.5);
    expect(knobPos(false, 30, 10)).toBe(1);
    expect(knobPos(true, -4, 10)).toBeCloseTo(0.6);
    expect(knobPos(true, -40, 10)).toBe(0);
  });
});

describe('multi-row stroke (UL2d)', () => {
  const rows = [0, 20, 40, 60, 80].map((top) => ({ top, bottom: top + 20 }));

  it('finds the row under the pointer, clamped to the ends', () => {
    expect(rowAtY(-10, rows)).toBe(0);
    expect(rowAtY(5, rows)).toBe(0);
    expect(rowAtY(20, rows)).toBe(1);
    expect(rowAtY(59.5, rows)).toBe(2);
    expect(rowAtY(500, rows)).toBe(4);
    expect(rowAtY(5, [])).toBe(-1);
  });

  it('covers every row between the first and the current one, both ways', () => {
    expect(strokeRange(1, 3)).toEqual({ from: 1, to: 3 });
    expect(strokeRange(3, 0)).toEqual({ from: 0, to: 3 });
    expect(inStroke(2, strokeRange(1, 3))).toBe(true);
    expect(inStroke(4, strokeRange(1, 3))).toBe(false);
  });

  it('sets the covered rows to the first one’s state and restores the rows left behind', () => {
    const before = [false, true, false, false, true];
    expect(applyStroke(before, 1, 3, false)).toEqual([false, false, false, false, true]);
    expect(applyStroke(before, 2, 4, true)).toEqual([false, true, true, true, true]);
    // moved back to the first row: only it keeps the new state
    expect(applyStroke(before, 2, 2, true)).toEqual([false, true, true, false, true]);
    expect(before).toEqual([false, true, false, false, true]);
  });
});

describe('knob stretch (UL2d2)', () => {
  it('stretches with speed, never past the max, and is round at rest', () => {
    expect(stretchFactor(0)).toBe(1);
    expect(stretchFactor(100)).toBeCloseTo(1.4);
    expect(stretchFactor(-100)).toBeCloseTo(1.4);
    expect(stretchFactor(1e6)).toBe(1.8);
  });

  it('smooths a velocity toward the new one, and relaxes to 0 when motion stops', () => {
    const v1 = smoothVelocity(0, 1000, 0.05, 0.05);
    expect(v1).toBeGreaterThan(550);
    expect(v1).toBeLessThan(700);
    expect(smoothVelocity(5, 100, 0, 0.05)).toBe(5);
    let v = 800;
    for (let i = 0; i < 30; i++) v = smoothVelocity(v, 0, 1 / 60, 0.05);
    expect(Math.abs(v)).toBeLessThan(1);
  });

  it('eases a position toward its target without overshooting', () => {
    let p = 0;
    for (let i = 0; i < 120; i++) {
      p = easeToward(p, 20, 1 / 60, 0.08);
      expect(p).toBeLessThanOrEqual(20);
    }
    expect(p).toBeGreaterThan(19.9);
    expect(easeToward(3, 20, 0, 0.08)).toBe(3);
  });

  it('keeps the leading edge and lets the trailing edge lag', () => {
    const d = 20;
    const right = knobBox(30, 150, d, 100); // width 20 * 1.6 = 32, moving right
    expect(right.width).toBeCloseTo(32);
    expect(right.left + right.width).toBeCloseTo(50);
    const left = knobBox(30, -150, d, 100); // moving left: the left edge is the leading one
    expect(left.left).toBeCloseTo(30);
    expect(left.width).toBeCloseTo(32);
  });

  it('stays inside the track and never exceeds its inner width', () => {
    const atStart = knobBox(0, 1000, 20, 100);
    expect(atStart.left).toBe(0);
    const atEnd = knobBox(80, -1000, 20, 100); // left edge leading, would stretch past the end
    expect(atEnd.left + atEnd.width).toBeLessThanOrEqual(100);
    const narrow = knobBox(0, 1e6, 20, 24);
    expect(narrow.width).toBe(24);
    expect(knobBox(10, 0, 20, 100)).toEqual({ left: 10, width: 20 });
  });
});
