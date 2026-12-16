import { describe, expect, it } from 'vitest';
import {
  applyStroke,
  gestureAxis,
  inStroke,
  knobPos,
  rowAtY,
  strokeRange,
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
