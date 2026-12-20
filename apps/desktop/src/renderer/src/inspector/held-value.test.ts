import { describe, expect, it } from 'vitest';
import {
  HOLD_MS,
  changedHeld,
  expiredHeld,
  heldShown,
  releasedHeld,
  sameParamValue,
  settledHeld,
  type HeldValue,
} from './held-value';

describe('slider held value (V03: external changes show while focused)', () => {
  it('nothing held: the engine value is shown', () => {
    expect(heldShown(expiredHeld(null, 0), 0.3)).toBe(0.3);
  });

  it('while the pointer drags, the dragged value wins over the HUD', () => {
    const h = changedHeld(0.8, true, 1000);
    expect(heldShown(expiredHeld(h, 99_999), 0.2)).toBe(0.8);
  });

  it('a keyboard change is held only until the HUD reports it, or for HOLD_MS', () => {
    const h = changedHeld(0.8, false, 1000);
    expect(heldShown(expiredHeld(h, 1100), 0.2)).toBe(0.8); // the HUD has not caught up yet
    expect(heldShown(expiredHeld(h, 1100), 0.8)).toBe(0.8);
    // After the hold, an external change (MIDI, another window) shows although the slider is focused.
    expect(heldShown(expiredHeld(h, 1000 + HOLD_MS), 0.5)).toBe(0.5);
  });

  it('once the HUD reported the sent value, later external changes show at once', () => {
    const h: HeldValue = changedHeld(0.8, false, 1000);
    expect(settledHeld(h, 0.2)).toBe(h); // not reported yet: keep holding
    const settled = settledHeld(h, 0.8);
    expect(settled).toBeNull();
    expect(heldShown(expiredHeld(settled, 1060), 0.1)).toBe(0.1);
    // A drag is never settled by the HUD (the pointer is still moving it).
    const drag = changedHeld(0.8, true, 1000);
    expect(settledHeld(drag, 0.8)).toBe(drag);
  });

  it('releasing the pointer keeps the released value for HOLD_MS (no snap back to an old HUD value)', () => {
    const h = releasedHeld(changedHeld(0.8, true, 1000), 5000);
    expect(heldShown(expiredHeld(h, 5100), 0.2)).toBe(0.8);
    expect(heldShown(expiredHeld(h, 5000 + HOLD_MS), 0.2)).toBe(0.2);
    expect(releasedHeld(null, 5000)).toBeNull();
  });

  it('vectors compare per component', () => {
    expect(sameParamValue([1, 2, 3], [1, 2, 3])).toBe(true);
    expect(sameParamValue([1, 2, 3], [1, 2, 4])).toBe(false);
    expect(sameParamValue(1, [1])).toBe(false);
    const h = changedHeld([1, 0, 0], false, 0);
    expect(heldShown(expiredHeld(h, HOLD_MS), [0, 1, 0])).toEqual([0, 1, 0]);
  });
});
