// SC06: the Euler display hint keeps the typed degrees while they still give the stored quaternion
// (near |y| = 90 too), and is dropped once the rotation changes some other way (undo / redo, an
// external edit), after which the degrees come from the quaternion again.
import { describe, expect, it } from 'vitest';
import { eulerDegToQuat, quatToEulerDeg } from '../scene/rotation';
import { createEulerHints, sameRotation, setEulerHint, shownEuler } from './euler-hint';

describe('Euler display hint', () => {
  it('without a hint the degrees come from the quaternion', () => {
    const h = createEulerHints();
    const q = eulerDegToQuat([10, 20, 30]);
    expect(shownEuler(h, 'a', q)).toEqual(quatToEulerDeg(q));
  });

  it.each([
    // V605: the order is YXZ (the scene's), so the lock is at |x| = 90
    [90, 30, 20],
    [-90, -45, 60],
    [89.9999, 12.5, -7],
    [90, 0, 45],
    [90.0001, 170, -170],
  ])('typed [%d, %d, %d] near |x| = 90 stays as typed', (x, y, z) => {
    const h = createEulerHints();
    const typed = [x, y, z];
    const q = eulerDegToQuat(typed);
    setEulerHint(h, 'a', typed);
    expect(shownEuler(h, 'a', q)).toEqual(typed);
    // the quaternion alone would show other degrees (the jump the hint avoids) for exact lock
    if (Math.abs(x) === 90) expect(quatToEulerDeg(q)).not.toEqual(typed);
    // and again (a re-render keeps it)
    expect(shownEuler(h, 'a', q)).toEqual(typed);
  });

  it('equivalent triples stay as typed (180 vs -180, a full turn)', () => {
    const h = createEulerHints();
    for (const typed of [
      [180, 0, 0],
      [0, 0, -180],
      [360, 0, 0],
      [190, 10, 0],
    ]) {
      setEulerHint(h, 'a', typed);
      expect(shownEuler(h, 'a', eulerDegToQuat(typed))).toEqual(typed);
    }
  });

  it('a quaternion with the other sign or not unit length still matches', () => {
    const h = createEulerHints();
    setEulerHint(h, 'a', [30, 90, 20]);
    const q = eulerDegToQuat([30, 90, 20]);
    expect(
      shownEuler(
        h,
        'a',
        q.map((v) => -v),
      ),
    ).toEqual([30, 90, 20]);
    expect(
      shownEuler(
        h,
        'a',
        q.map((v) => v * 2),
      ),
    ).toEqual([30, 90, 20]);
  });

  it('a rotation change (undo / redo / external) drops the hint for good', () => {
    const h = createEulerHints();
    const typed = [30, 90, 20];
    const q = eulerDegToQuat(typed);
    setEulerHint(h, 'a', typed);
    // undo back to identity: recomputed, and the hint is gone
    expect(shownEuler(h, 'a', [0, 0, 0, 1])).toEqual([0, 0, 0]);
    expect(h.has('a')).toBe(false);
    // redo to the typed rotation: computed from the quaternion now (not the old hint)
    expect(shownEuler(h, 'a', q)).toEqual(quatToEulerDeg(q));
    // an external change by a tiny angle above the tolerance drops it too
    setEulerHint(h, 'a', typed);
    expect(shownEuler(h, 'a', eulerDegToQuat([30, 90, 20.01]))).not.toEqual(typed);
    expect(h.has('a')).toBe(false);
  });

  it('is per entity', () => {
    const h = createEulerHints();
    setEulerHint(h, 'a', [30, 90, 20]);
    const q = eulerDegToQuat([30, 90, 20]);
    expect(shownEuler(h, 'b', q)).toEqual(quatToEulerDeg(q));
    expect(shownEuler(h, 'a', q)).toEqual([30, 90, 20]);
  });

  it('sameRotation tolerance', () => {
    const q = eulerDegToQuat([10, 20, 30]);
    expect(sameRotation(q, q)).toBe(true);
    expect(sameRotation(q, eulerDegToQuat([10, 20, 30.0001]))).toBe(true);
    expect(sameRotation(q, eulerDegToQuat([10, 20, 30.01]))).toBe(false);
  });
});
